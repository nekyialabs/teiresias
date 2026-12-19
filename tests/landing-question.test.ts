/**
 * Phase 7 n5, the landing question and the read side.
 *
 *   the queue        audit gaps (after the ledger audit baseline),
 *                    unexplained changes, due claims, restatements, links
 *                    the daemon proposed (never a shadow row), unsourced
 *                    lessons: in that order, oldest first
 *   one a day        asked at the first landing of the mind's day, in
 *                    orient after N2's blocks
 *   landing_answer   the mind's own answer, retrospective, never the
 *                    daemon's; a decline is final, not_now requeues
 *   growth_read      counts only
 *   the read side    with landing_question: the links the mind made
 *                    itself in graph_look {mode: walk} and episode_recall
 *                    (never a tend pair or a proposal it confirmed),
 *                    lineage in spine_read and compass_read, each empty
 *                    (byte for byte) with nothing to show; and empty
 *                    without landing_question whatever is kept, as for
 *                    minds shaped like the live Ewart, Rusty and Corin
 *
 * A mind without the flag reads exactly what it read without the addition
 * (each test shows the text with the flag on is the text with it off, plus
 * the one block or line the flag adds), its tools/list lacks the two verbs,
 * and nothing is asked or written.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";

import { computeLedgerAudit, LEDGER_AUDIT_STEP } from "../src/daemon/ledger-audit";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { dueDay } from "../src/tools/ritual/orient-reasons";
import { describeAnswer, handleLandingAnswer, LANDING_ANSWER_TOOL } from "../src/tools/landing/answer";
import { GROWTH_KEYS, GROWTH_READ_TOOL, handleGrowthRead } from "../src/tools/growth/read";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import { knownToolNames, landingTools, listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { daemonContext, mcpContext } from "../src/memory/context";
import { readOrganSpec } from "../src/memory/organs";
import { confirmLink, declineLink, writeTendPair } from "../src/memory/links";
import { acceptConsolidation } from "../src/memory/consolidations";
import { withTx } from "../src/memory/tx";
import {
  answerLandingQuestion, dayOf, LANDING_KINDS, landingQueue, LandingRefused, nextLandingQuestion, PER_KIND, quote,
  QUOTE_CHARS, RESTATES_DAYS, subjectBody,
} from "../src/memory/landing-question";
import { isRefusal } from "../src/mcp/protocol";
import { handleMindGraph } from "../src/tools/graph/walk";
import { LINKED_KEYS, linkedJson, withBlock, withLinked, withLinkedJson } from "../src/memory/lineage";
import { recallEpisodes } from "../src/tools/episode/recall";
import {
  answerSheet, pickRestatements, probeSheet, readOnlyUrl, refuseLive, scoreProbe, scoreVerdict, simulatedMoment, simulateLandings, wilson,
  type Answerer, type ProbeAnswer, type ProbeItem, type ProbeSheet,
} from "../scripts/maintenance/lib/invention-probe";
import { handleCompassCalibrate } from "../src/tools/compass/calibrate";
import { handleCompassRead } from "../src/tools/compass/read";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { handleGraphWalk } from "../src/tools/graph/walk";
import { handleSpineAmend } from "../src/tools/spine/amend";
import { handleSpineRead } from "../src/tools/spine/read";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { addDays, localDay, mindTimeZone } from "../src/shared/time";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { DUE_ITEM, DUE_LINE } from "../src/voice/orient";
import {
  KEPT_DESPITE_SAID, LINK_KEPT_DESPITE_NOT_OVERTURNED, ACCEPTED_BY_YOU, CONFIRMED_BY_YOU, LINKED_BY_YOU,
  LINKED_IN_TEND,
} from "../src/voice/links";
import {
  COMPASS_LINEAGE_ITEM, COMPASS_LINEAGE_MORE, SPINE_LINEAGE_HEAD, SPINE_LINEAGE_ITEM,
} from "../src/voice/compass";
import {
  KEPT_DONT_KNOW, KEPT_LINK, KEPT_NOT_NOW, LANDING_ANSWER_DESCRIPTION, LANDING_BAD_CHOICE, LANDING_NEEDS_CHOICE,
  LANDING_NEEDS_ID, LANDING_REFUSED, QUESTION_ANSWERED, ASK_CHANGE, ASK_COMPASS, ASK_DUE, ASK_LESSON, ASK_LINK,
  ASK_LINK_KEPT_DESPITE, ASK_RESTATES, ASK_SPINE_ADDED, ASK_SPINE_LEFT, HOW_TO_ANSWER, HOW_TO_ANSWER_LINK,
  LINK_END_SAID, LINK_RESTS_ON, NO_SUCH_QUESTION, QUESTION_GONE, QUESTION_LINE,
} from "../src/voice/landing";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };
const HOUR = 3_600_000;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});

after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE landing_questions, self_changes, mind_self, compass_history, compass_provenance, compass, identity, predictions,
             landings, entities, observations, journals, events, migration_reports, night_log,
             subconscious, embeddings, memory_links, relations, daemon_proposals, consolidation_groups, citations
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('landing_question', 'reasons_kept', 'links', 'tool_aliases', 'forgetting');
    UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'mood_cloud';
  `);
  resetToolSurfaceForTests();
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function count(table: string): Promise<number> {
  return (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))[0].n;
}

async function setting(key: string, on: boolean): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
}
const flag = (on = true) => setting("landing_question", on);

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}

/**
 * The mind's own day, k local days from today (negative: ago), as YYYY-MM-DD. Calendar days in the mind's zone, never
 * k x 24 hours: on a 25-hour day (the clocks going back) a landing 24 hours on is the same local day, and "one question
 * a day" asks nothing (23:xx UTC on 24 Oct 2026 in London, with the next landing on the 25th).
 */
const dayAt = (k: number) => addDays(localDay(new Date(), mindTimeZone(t.env)), k);
/** A landing on the mind's day k days from now: noon on that day (UTC noon is that date in any zone within 12 hours of it), and now itself for k = 0. */
const landingDay = (k: number) => (k === 0 ? new Date() : new Date(`${dayAt(k)}T12:00:00Z`));

async function entity(name = "Tova", type = "person"): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}

async function obs(e: number, content: string, hoursAgo = 0, extra: { knownAs?: string; writtenBy?: string; weight?: string } = {}): Promise<number> {
  return (await rows<{ id: number }>(`
    INSERT INTO observations (entity_id, content, added_at, known_as, written_by, weight)
    VALUES ($1, $2, NOW() - $3::interval, $4, $5, $6) RETURNING id`,
    [e, content, `${hoursAgo} hours`, extra.knownAs ?? "lived", extra.writtenBy ?? "self", extra.weight ?? "light"]))[0].id;
}

/** A newer memory that superseded an older one of the same entity (observations.ts supersede). */
async function restated(e: number, older: string, newer: string, hoursAgo = 1): Promise<{ a: number; b: number }> {
  const b = await obs(e, older, hoursAgo + 48);
  const a = await obs(e, newer, hoursAgo);
  await t.db.query(`UPDATE observations SET valid_until = NOW(), superseded_by = $1 WHERE id = $2`, [a, b]);
  await t.db.query(`UPDATE observations SET supersedes = $1 WHERE id = $2`, [b, a]);
  return { a, b };
}

/** The ledger audit baseline, stopped `hoursAgo` ago: gaps after it are asked about. */
async function baseline(hoursAgo = 24): Promise<Date> {
  const until = new Date(Date.now() - hoursAgo * HOUR);
  await t.db.query(`INSERT INTO migration_reports (step, item, detail, at) VALUES ($1, 'baseline', $2::jsonb, $3)`,
    [LEDGER_AUDIT_STEP, JSON.stringify({ until: until.toISOString() }), until.toISOString()]);
  return until;
}

async function spineRow(section: string, content: string, hoursAgo: number, writtenBy: string | null = "self"): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO identity (section, content, timestamp, written_by) VALUES ($1, $2, NOW() - $3::interval, $4) RETURNING id`,
    [section, content, `${hoursAgo} hours`, writtenBy]))[0].id;
}

async function compassRow(content = "tend what grows", weight = 0.7): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO compass (kind, content, weight) VALUES ('value', $1, $2) RETURNING id`, [content, weight]))[0].id;
}

/** A calibrate kept in compass_history `hoursAgo` ago, with no change kept beside it. */
async function calibrated(compassId: number, before: string, weight: number, hoursAgo: number): Promise<number> {
  return (await rows<{ id: number }>(`
    INSERT INTO compass_history (compass_id, content, weight, replaced_at, written_by)
    VALUES ($1, $2, $3, NOW() - $4::interval, 'self') RETURNING id`, [compassId, before, weight, `${hoursAgo} hours`]))[0].id;
}

/** A change the mind kept in itself; with no reason unless one is given. */
async function change(what: string, hoursAgo = 0, reason: string | null = null, writtenBy = "self"): Promise<number> {
  return (await rows<{ id: number }>(`
    INSERT INTO self_changes (changed_at, recorded_at, kind, what, reason, known_as, written_by)
    VALUES (NOW() - $2::interval, NOW() - $2::interval, 'noticed', $1, $3, 'lived', $4) RETURNING id`,
    [what, `${hoursAgo} hours`, reason, writtenBy]))[0].id;
}

async function claim(text: string, expectBy: string | null, extra: { status?: string; lesson?: string; evidence?: number } = {}): Promise<number> {
  return (await rows<{ id: number }>(`
    INSERT INTO predictions (claim, expect_by, status, resolved_at, lesson, evidence_table, evidence_id)
    VALUES ($1, $2, $3, CASE WHEN $3 = 'open' THEN NULL ELSE NOW() END, $4, $5, $6) RETURNING id`,
    [text, expectBy, extra.status ?? "open", extra.lesson ?? null, extra.evidence ? "observations" : null, extra.evidence ?? null]))[0].id;
}

/** A link the daemon proposes for the mind, or keeps for itself (shadow). */
async function proposed(from: number, to: number, kind: string | null, shadow = false): Promise<number> {
  return (await rows<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, judgment, shadow)
    VALUES ('observations', $1, 'observations', $2, $3, $4, 'proposed', 'derived', 'daemon:resolver', 'names it', $5)
    RETURNING id`, [String(from), String(to), kind ? "history" : "derivation", kind, shadow]))[0].id;
}

/** A link the mind made itself, confirmed as it is written. */
async function ownLink(fromTable: string, from: number, toTable: string, to: number, kind: string | null, reason: string | null = null): Promise<number> {
  return (await rows<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, reason)
    VALUES ($1, $2, $3, $4, $5, $6, 'confirmed', 'lived', 'self', $7) RETURNING id`,
    [fromTable, String(from), toTable, String(to), kind ? "history" : "derivation", kind, reason]))[0].id;
}

/** A pair the mind accepted in ritual_tend, kept as the accept keeps it (writeTendPair, as self:tend). */
async function acceptedPair(a: number, b: number): Promise<number> {
  const w = await withTx(t.env, (tx) => writeTendPair(tx, mcpContext({ actor: "self:tend" }), { a, b, judgment: "co-surfaced in tend" }));
  assert.ok(w && w.status === "confirmed", "the tend pair is kept, confirmed");
  return w!.id;
}

/**
 * A gist of `members` the daemon offered and the mind accepted in
 * ritual_tend (memory/consolidations.ts), kept as offered: the daemon's
 * reading, derived, on entity `e`. Its proposal is the record of the accept.
 */
async function acceptedGist(e: number, members: number[]): Promise<{ gist: number; proposal: number }> {
  const [{ id }] = await rows<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, from_entity_id, reason, confidence, detail)
    VALUES ('consolidation', $1, 'a gathering', 0.5, $2::jsonb) RETURNING id`,
    [e, JSON.stringify({ entity_id: e, members, gist: "the rowan, the whole year", model: "test" })]);
  const kept = await acceptConsolidation(t.env, mcpContext({ actor: "self:tend" }), id);
  return { gist: kept.observationId, proposal: id };
}

/** A link the daemon proposed and the mind confirmed (mind_link confirm, or answered to a landing question): still the daemon's row. */
async function confirmedProposal(from: number, to: number, kind: string): Promise<number> {
  const id = await proposed(from, to, kind);
  await withTx(t.env, (tx) => confirmLink(tx, mcpContext({ knownAs: "lived" }), id, "so it is"));
  return id;
}

/** One of each kind, in the order the queue asks them, and what each is about. */
async function seedEveryKind(): Promise<Record<string, string>> {
  await baseline(24);
  const tova = await entity();
  const spine = await spineRow("texture.garden", "I tend things", 2);
  const cid = await compassRow("tend what grows, and let go", 0.8);
  const hist = await calibrated(cid, "tend what grows", 0.7, 1);
  const ch = await change("I leap less", 3);
  const due = await claim("the rowan fruits", dayAt(-2));
  const { a, b } = await restated(tova, "Tova planted the rowan", "Tova planted the rowan, in the rain");
  const x = await obs(tova, "the rowan flowered", 30);
  const y = await obs(tova, "the rowan fruited", 5);
  const link = await proposed(y, x, "continues");
  const lesson = await claim("it rains on Sunday", dayAt(-5), { status: "held", lesson: "the forecast knows" });
  return {
    audit_gap: `identity:${spine}`, audit_gap_compass: `compass_history:${hist}`, unexplained_change: `self_changes:${ch}`,
    due_prediction: `predictions:${due}`, restates: `observations:${a}|observations:${b}`, ambiguous_link: `memory_links:${link}`,
    unsourced_lesson: `predictions:${lesson}`,
  };
}

const subjectOf = (c: { a: { table: string; id: string }; b: { table: string; id: string } | null }) =>
  `${c.a.table}:${c.a.id}${c.b && c.b.table !== "compass" ? `|${c.b.table}:${c.b.id}` : ""}`;

/**
 * One orient from the state as it stands, on a clock frozen where it stands
 * (PGlite reads Date, so NOW() too: orient stamps the landing's minute), with
 * the landing it recorded taken back, its number too (orient says the landing
 * number), so the next one reads from the same record.
 *
 * A test that sets two renders side by side gives both the same `at`: each
 * render freezing the clock where it found it was two moments, and when the
 * minute turned between them the header and every "m ago" differed, so the
 * texts did (31 Oct 2026, one failure in a full run). Math.random is the
 * same sequence for each render, as any draw in orient (Rising) is then the
 * same draw.
 */
async function orientAsIs(at: number = Date.now()): Promise<string> {
  mock.timers.enable({ apis: ["Date"], now: at });
  const random = Math.random;
  let s = 42;
  Math.random = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
  try {
    const [{ last }] = await rows<{ last: number }>(`SELECT COALESCE(MAX(id), 0)::int AS last FROM landings`);
    const out = await handleMindOrient(t.env);
    await t.db.query(`DELETE FROM landings WHERE id > $1`, [last]);
    await t.db.query(`SELECT setval(pg_get_serial_sequence('landings', 'id'), GREATEST($1::int, 1), $1::int > 0)`, [last]);
    return out;
  } finally {
    Math.random = random;
    mock.timers.reset();
  }
}

/** The question block of an orient text, with the blank line after it; "" when it has none. */
function questionBlock(orient: string): string {
  const at = orient.indexOf("**One question, if you want it:**");
  return at < 0 ? "" : orient.slice(at, orient.indexOf("\n\n", at) + 2);
}

// ---------------------------------------------------------------------------
// Flag off: nothing changes
// ---------------------------------------------------------------------------

test("flag off: nothing is asked or written with every kind waiting; switched on, the same state orients to the same text plus the one question block", async () => {
  await seedEveryKind();
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '8 hours')`);

  const at = Date.now();
  const off = await orientAsIs(at);
  assert.ok(off.includes("Since you last landed"), "the orient itself is there");
  assert.equal(questionBlock(off), "");
  assert.ok(!off.includes("One question"));
  assert.equal(await count("landing_questions"), 0);
  // Every kind was waiting: with the flag on, each would be asked in its turn.
  assert.deepEqual([...new Set((await landingQueue(t.env)).map((c) => c.kind))], [...LANDING_KINDS]);

  // The same state, the flag on: the text is the text it was, with one block more.
  await flag(true);
  const on = await orientAsIs(at);
  const block = questionBlock(on);
  assert.ok(block.startsWith("**One question, if you want it:**"), on);
  assert.equal(on.replace(block, ""), off);
  assert.equal(await count("landing_questions"), 1);
});

test("flag on with nothing to ask: orient is the orient it is with the flag off, and nothing is written", async () => {
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '8 hours')`);
  // Nothing waits: a pre-baseline gap, a reasoned change, a claim not yet due, a shadow link.
  await spineRow("texture.old", "from before the ledger", 72);
  await baseline(24);
  await change("I leap less", 3, "the hare slept");
  await claim("the swifts come back", dayAt(3));
  const tova = await entity();
  await proposed(await obs(tova, "later", 1), await obs(tova, "earlier", 30), "continues", true);
  assert.deepEqual(await landingQueue(t.env), []);

  const at = Date.now();
  const off = await orientAsIs(at);
  assert.ok(off.includes("Since you last landed"), "the orient itself is there");
  await flag(true);
  assert.equal(await orientAsIs(at), off);
  assert.equal(await count("landing_questions"), 0);
  assert.deepEqual(await landingQueue(t.env), []);
});

test("tools: with the flag off neither n5 verb is listed or answers; landing_question lists landing_answer after ritual_orient and growth_read after spine_read", async () => {
  const bare = (await listTools(t.env)).map((x) => x.name);
  let names = bare;
  assert.ok(!names.includes("landing_answer") && !names.includes("growth_read"));
  assert.equal(await resolveTool(t.env, "landing_answer"), undefined);
  assert.equal(await resolveTool(t.env, "growth_read"), undefined);
  // The layer with the flag off is the registry itself.
  assert.equal(landingTools(TOOLS, false), TOOLS);

  await flag(true);
  const listed = await listTools(t.env);
  names = listed.map((x) => x.name);
  assert.deepEqual(names.slice(0, 2), ["ritual_orient", "landing_answer"]);
  assert.equal(names[names.indexOf("spine_read") + 1], "growth_read");
  assert.deepEqual(names.filter((n) => n !== "landing_answer" && n !== "growth_read"), bare);
  assert.equal(await resolveTool(t.env, "landing_answer"), mcpToolHandlers.landing_answer);
  assert.equal(await resolveTool(t.env, "growth_read"), mcpToolHandlers.growth_read);
  assert.deepEqual(listed.find((x) => x.name === "landing_answer"), LANDING_ANSWER_TOOL);
  assert.deepEqual(listed.find((x) => x.name === "growth_read"), GROWTH_READ_TOOL);
  assert.equal(names.filter((n) => n === "landing_answer").length, 1);
  assert.equal(names.filter((n) => n === "growth_read").length, 1);
  // No grown verb may wear either name, whatever the flag.
  await flag(false);
  const known = await knownToolNames(t.env);
  assert.ok(known.has("landing_answer") && known.has("growth_read"));
});

test("tools: a verb grown before n5 under an n5 name still answers, and is listed, while the flag is off, as at 1432e04; with it on the name is n5's; no verb is grown under either name from now on, and every other growth or landing name is free", async () => {
  const feeds = `'{"search":true,"dreams":false,"orient":false}'::jsonb`;
  await t.db.query(`
    INSERT INTO organs (name, origin, archetype, lineage, purpose, verbs, feeds, grown_at) VALUES
      ('growth', 'grown', 'ledger', 'self', 'How the garden grows.', '[{"verb":"read","description":"Note a growth.","fields":[]}]'::jsonb, ${feeds}, NOW()),
      ('landing', 'grown', 'ledger', 'self', 'Where the herons land.', '[{"verb":"answer","description":"Note a landing.","fields":[]}]'::jsonb, ${feeds}, NOW())`);
  try {
    const grown = async (name: string, organ: string) => {
      const handler = await resolveTool(t.env, name);
      assert.ok(handler, `${name} answers`);
      assert.notEqual(handler, mcpToolHandlers[name], `${name} is the grown verb, not n5's`);
      assert.equal(await handler!(t.env, { list: true }), `${organ} has no entries yet.`);
      const listed = (await listTools(t.env)).filter((x) => x.name === name);
      assert.equal(listed.length, 1, `${name} listed once`);
      assert.notDeepEqual(listed[0], name === "growth_read" ? GROWTH_READ_TOOL : LANDING_ANSWER_TOOL);
    };
    // Flag off: the grown verbs answer and are listed.
    await grown("growth_read", "growth");
    await grown("landing_answer", "landing");
    // landing_question on: both are n5's, each listed once, as n5's, the grown verb of that name not beside it.
    await flag(true);
    assert.equal(await resolveTool(t.env, "landing_answer"), mcpToolHandlers.landing_answer);
    assert.equal(await resolveTool(t.env, "growth_read"), mcpToolHandlers.growth_read);
    const n5Listed = async (name: string, def: unknown) => {
      const listed = (await listTools(t.env)).filter((x) => x.name === name);
      assert.equal(listed.length, 1, `${name} listed once`);
      assert.deepEqual(listed[0], def, `${name} is listed as n5's`);
    };
    await n5Listed("landing_answer", LANDING_ANSWER_TOOL);
    await n5Listed("growth_read", GROWTH_READ_TOOL);
    const names = (await listTools(t.env)).map((x) => x.name);
    assert.equal(new Set(names).size, names.length, "no name listed twice");
    // Off again: the grown verbs are theirs again.
    await flag(false);
    await grown("growth_read", "growth");
    await grown("landing_answer", "landing");
  } finally {
    await t.db.query(`DELETE FROM organs WHERE origin = 'grown'`);
  }

  // From now on no organ is grown whose verb is either name exactly
  // (knownToolNames, whatever the flag); every other growth or landing
  // name is as free as it was at 1432e04, a growth proposed before the
  // deploy and accepted after it too.
  try {
    const grow = (await resolveTool(t.env, "organ_grow"))!;
    const spec = (name: string, verb: string) => ({ name, archetype: "ledger", purpose: "Kept as I go.", verbs: [{ verb, description: "Note one.", fields: [] }] });
    assert.equal(await grow(t.env, spec("growth", "read")), "Not proposed:\n· the verb growth_read is already a tool name");
    assert.equal(await grow(t.env, spec("landing", "answer")), "Not proposed:\n· the verb landing_answer is already a tool name");
    for (const [name, verb] of [["growth_log", "note"], ["landing", "note"], ["growth", "tend"]]) {
      assert.deepEqual(readOrganSpec(spec(name, verb)).problems, [], name);
      assert.match(await grow(t.env, spec(name, verb)), new RegExp(`^Proposed growing ${name} \\(ledger\\), proposal #\\d+\\. Nothing has grown yet\\.`), name);
    }
  } finally {
    await t.db.query(`DELETE FROM daemon_proposals WHERE proposal_type = 'organ_growth'`);
  }
});

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

test("the queue: kinds in order, oldest first within a kind; never a shadow row; audit gaps only after the ledger audit baseline", async () => {
  const want = await seedEveryKind();
  // Before the baseline: a spine row, a calibrate. A spine row someone else wrote. A reasoned change.
  await spineRow("texture.old", "from before the ledger", 72);
  await calibrated(await compassRow("old bearing"), "older still", 0.5, 72);
  await spineRow("texture.dashboard", "written through the HTTP door", 2, "http:dashboard");
  await change("I am quieter", 2, "the house is still");
  // A second restatement, older than the first; a shadow link; a told change.
  const tova = (await rows<{ id: number }>(`SELECT id FROM entities WHERE name = 'Tova'`))[0].id;
  const earlier = await restated(tova, "the kettle is broken", "the kettle is broken still", 20);
  await proposed(await obs(tova, "a", 2), await obs(tova, "b", 40), "resolves", true);

  const queue = await landingQueue(t.env);
  assert.deepEqual(queue.map((c) => c.kind), [
    "audit_gap", "audit_gap", "unexplained_change", "due_prediction", "restates", "restates", "ambiguous_link", "unsourced_lesson",
  ]);
  assert.deepEqual(queue.map(subjectOf), [
    want.audit_gap, want.audit_gap_compass, want.unexplained_change, want.due_prediction,
    `observations:${earlier.a}|observations:${earlier.b}`, want.restates, want.ambiguous_link, want.unsourced_lesson,
  ]);
  assert.ok(queue.every((c) => c.lastAsked === null));

  // The audit gaps are the ones the nightly audit counts after its baseline, the HTTP door's spine row aside.
  const floor = new Date(Date.now() - 24 * HOUR);
  const audit = await computeLedgerAudit(t.env, floor);
  assert.equal(audit.compass_replaced.count, 1);
  assert.equal(audit.identity_added.count, 2);
  assert.equal(queue.filter((c) => c.kind === "audit_gap").length, audit.compass_replaced.count + audit.identity_added.count - 1);

  // The same record, the same day: the same queue.
  assert.deepEqual((await landingQueue(t.env)).map(subjectOf), queue.map(subjectOf));
});

test("the queue leaves out subjects answered finally before it takes PER_KIND of a kind: answers never crowd out a subject still to ask", async () => {
  const n = PER_KIND + 1;
  /** `count` final answers of `kind` on the subjects `subjects` gives (SQL over g), one a day, from `back` days ago back. */
  const answered = async (kind: string, subjects: string, count: number, back: number, choice = "dont_know") => {
    await t.db.query(`
      INSERT INTO landing_questions (asked_on, kind, a_table, a_id, b_table, b_id, choice, answer, answered_at, written_by)
      SELECT CURRENT_DATE - g - $3::int, $1, s.a_table, s.a_id, s.b_table, s.b_id, $2, CASE WHEN $2 = 'answered' THEN 'so it was' END, NOW(), 'self'
      FROM generate_series(1, $4::int) g, LATERAL (${subjects}) s`, [kind, choice, back, count]);
  };

  // PER_KIND + 1 unexplained changes, oldest first; the oldest PER_KIND each answered finally.
  await t.db.query(`
    INSERT INTO self_changes (changed_at, recorded_at, kind, what, known_as, written_by)
    SELECT NOW() - make_interval(hours => 2000 - g), NOW() - make_interval(hours => 2000 - g), 'noticed', 'change ' || g, 'lived', 'self'
    FROM generate_series(1, $1::int) g`, [n]);
  await answered("unexplained_change", `SELECT 'self_changes' AS a_table, g::text AS a_id, NULL AS b_table, NULL AS b_id`, PER_KIND, 0);

  // PER_KIND + 1 restated pairs in the last 30 days (newer 2g, older 2g - 1); the oldest PER_KIND answered finally, three ways.
  const tova = await entity();
  await t.db.query(`
    INSERT INTO observations (id, entity_id, content, added_at, known_as, written_by, weight)
    SELECT i, $1, 'kettle ' || i, NOW() - make_interval(mins => 30000 - i), 'lived', 'self', 'light'
    FROM generate_series(1, $2::int) i`, [tova, 2 * n]);
  await t.db.query(`SELECT setval(pg_get_serial_sequence('observations', 'id'), $1::int)`, [2 * n]);
  await t.db.query(`UPDATE observations SET supersedes = id - 1 WHERE id % 2 = 0`);
  for (const [from, choice] of [[0, "dont_know"], [70, "nothing_changed"], [140, "answered"]] as const) {
    await answered("restates",
      `SELECT 'observations' AS a_table, (2 * (g + ${from}))::text AS a_id, 'observations' AS b_table, (2 * (g + ${from}) - 1)::text AS b_id`,
      from === 140 ? PER_KIND - 140 : 70, 1000 + from, choice);
  }

  // PER_KIND + 1 calibrates after the ledger audit baseline, none with a change kept; the oldest PER_KIND answered finally.
  await baseline(24 * 400);
  const cid = await compassRow("tend what grows", 0.7);
  await t.db.query(`
    INSERT INTO compass_history (compass_id, content, weight, replaced_at, written_by)
    SELECT $1, 'bearing ' || g, 0.5, NOW() - make_interval(hours => 5000 - g), 'self'
    FROM generate_series(1, $2::int) g`, [cid, n]);
  await answered("audit_gap", `SELECT 'compass_history' AS a_table, g::text AS a_id, 'compass' AS b_table, '${cid}' AS b_id`, PER_KIND, 2000);

  const queue = await landingQueue(t.env);
  const of = (kind: string) => queue.filter((c) => c.kind === kind).map(subjectOf);
  assert.deepEqual(of("unexplained_change"), [`self_changes:${n}`], "the one never asked is asked");
  assert.deepEqual(of("restates"), [`observations:${2 * n}|observations:${2 * n - 1}`]);
  assert.deepEqual(of("audit_gap"), [`compass_history:${n}`]);
  assert.ok(queue.every((c) => c.lastAsked === null), "nothing answered finally comes back");
});

test("each question says what the record holds, with its days: a spine row gained or left, a bearing before and after, a claim due, a lesson", async () => {
  const now = new Date();
  const until = await baseline(24);
  const gained = await spineRow("texture.garden", "I tend things", 2);
  const left = await spineRow("texture.quiet", "I keep the night", 30);
  await t.db.query(`UPDATE identity SET archived_at = NOW() - interval '1 hour' WHERE id = $1`, [left]);
  const cid = await compassRow("tend what grows, and let go", 0.8);
  const first = await calibrated(cid, "tend what grows", 0.7, 3);
  await calibrated(cid, "tend what grows, mostly", 0.75, 2);
  const due = await claim("the rowan fruits", dayAt(-2));
  const lesson = await claim("it rains on Sunday", dayAt(-5), { status: "failed", lesson: "the forecast knows less than the swifts" });
  const body = async (kind: (typeof LANDING_KINDS)[number], a: [string, number], b: [string, number] | null = null) =>
    subjectBody(t.env, kind, { table: a[0] as never, id: String(a[1]) }, b ? { table: b[0] as never, id: String(b[1]) } : null, now);
  const day = (hoursAgo: number) => dayOf(new Date(Date.now() - hoursAgo * HOUR), now);

  assert.equal(await body("audit_gap", ["identity", gained]), ASK_SPINE_ADDED(day(2), "texture.garden: I tend things", String(gained)));
  assert.equal(await body("audit_gap", ["identity", left]), ASK_SPINE_LEFT(day(1), "texture.quiet: I keep the night", String(left), day(30)));
  // The first calibrate: what it said before it, and after it (the next one kept), not the row as it is now.
  assert.equal(await body("audit_gap", ["compass_history", first], ["compass", cid]),
    ASK_COMPASS(day(3), String(cid), "tend what grows", "0.70", "tend what grows, mostly", "0.75"));
  assert.match((await body("audit_gap", ["compass_history", first + 1], ["compass", cid]))!, /After: "tend what grows, and let go" \(weight 0\.80\)/);
  assert.equal(await body("due_prediction", ["predictions", due]),
    ASK_DUE(dayOf(now, now), "the rowan fruits", String(due), dayOf(new Date(`${dayAt(-2)}T12:00:00Z`), now)));
  assert.equal(await body("unsourced_lesson", ["predictions", lesson]),
    ASK_LESSON(dayOf(now, now), String(lesson), "it rains on Sunday", "failed", "the forecast knows less than the swifts"));
  assert.match(ASK_DUE("1 Oct", "x", "3", "2 Oct"), /^On 1 Oct you predicted "x" \(prediction #3\), by 2 Oct\. It is past its date and still open\. How did it go\? Only edit \{action: "claim_resolved"\} closes it; an answer here is kept beside it\.$/);
  // Gone since: no question about it.
  await t.db.query(`DELETE FROM identity WHERE id = $1`, [gained]);
  assert.equal(await body("audit_gap", ["identity", gained]), null);
  assert.ok(until < now);
});

test("restatements: only the last 30 days, never a derived memory, and not a pair the mind has linked or declined", async () => {
  const tova = await entity();
  await restated(tova, "old words", "old words again", (RESTATES_DAYS + 1) * 24);
  const derived = await restated(tova, "a", "a, read by the daemon", 2);
  await t.db.query(`UPDATE observations SET known_as = 'derived', written_by = 'daemon:consolidation', source = 'consolidated' WHERE id = $1`, [derived.a]);
  const linked = await restated(tova, "the swifts came", "the swifts came back", 3);
  await ownLink("observations", linked.a, "observations", linked.b, "restates");
  const declined = await restated(tova, "it rained", "it rained all day", 4);
  const d = await proposed(declined.a, declined.b, "restates");
  await t.db.query(`UPDATE memory_links SET status = 'declined', resolved_at = NOW() WHERE id = $1`, [d]);
  const asked = await restated(tova, "the rowan is bare", "the rowan is bare now", 5);
  // The declined link is no question either: only a proposed one is.
  const queue = await landingQueue(t.env);
  assert.deepEqual(queue.map(subjectOf), [`observations:${asked.a}|observations:${asked.b}`]);
});

// ---------------------------------------------------------------------------
// One a day, in orient
// ---------------------------------------------------------------------------

test("flag on: one question a day, after N2's blocks and before what the mind carries; a later landing that day is asked nothing", async () => {
  await flag(true);
  await setting("reasons_kept", true);
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '8 hours')`);
  const due = await claim("the kettle is fixed by Friday", dayAt(-3));
  const tova = await entity();
  const { a, b } = await restated(tova, "Tova planted the rowan", "Tova planted the rowan, in the rain");

  const out = await handleMindOrient(t.env);
  const [{ added_at: aAt }] = await rows<{ added_at: Date }>(`SELECT added_at FROM observations WHERE id = $1`, [a]);
  const [{ added_at: bAt }] = await rows<{ added_at: Date }>(`SELECT added_at FROM observations WHERE id = $1`, [b]);
  const now = new Date();
  // The due claim is asked about first (its kind comes before restates).
  const [{ id: qid, kind }] = await rows<{ id: number; kind: string }>(`SELECT id, kind FROM landing_questions`);
  assert.equal(kind, "due_prediction");
  assert.ok(out.includes(`**One question, if you want it:** On `), out);
  const dueLine = DUE_LINE(DUE_ITEM(due, "the kettle is fixed by Friday", dueDay(dayAt(-3), now)), 1);
  const questionAt = out.indexOf("**One question, if you want it:**");
  assert.ok(out.indexOf(dueLine) >= 0 && out.indexOf(dueLine) < questionAt, "after N2's blocks");
  assert.ok(questionAt < out.indexOf("**What you're carrying:**"));
  assert.ok(out.includes(`${HOW_TO_ANSWER(qid)}\n\n`), out);

  // A later landing that day: nothing asked, nothing written.
  const next = await handleMindOrient(t.env);
  assert.ok(!next.includes("One question"));
  assert.equal(await count("landing_questions"), 1);

  // The next day, the restatement (the claim is still waiting, unanswered: it goes after). Its days are said from the day it is
  // asked: on New Year's Day a memory of 31 Dec carries its year (#24).
  const askedOn = landingDay(1);
  const tomorrow = await nextLandingQuestion(t.env, { now: askedOn });
  assert.equal(tomorrow!.kind, "restates");
  assert.equal(tomorrow!.text, QUESTION_LINE(
    ASK_RESTATES(dayOf(aAt, askedOn), quote("Tova planted the rowan, in the rain"), String(a), dayOf(bAt, askedOn), quote("Tova planted the rowan"), String(b), true),
    HOW_TO_ANSWER(tomorrow!.id)));
  assert.match(tomorrow!.text, /^\*\*One question, if you want it:\*\* On \d+ \w{3}(?: \d{4})? you wrote: "Tova planted the rowan, in the rain" \(#\d+\)\. On \d+ \w{3}(?: \d{4})?: "Tova planted the rowan" \(#\d+\)\. Did something change between them\? tend \{action: "answer", id: 2, choice: answered \| dont_know \| nothing_changed \| not_now, answer\?\}\. Any of these is a full answer\. Whatever you say is kept as looked back on today, not as what you knew then\.$/);
});

test("long memories are quoted to about 300 characters on one line; a question never offers a reason", async () => {
  const tova = await entity();
  const long = `${"the rowan ".repeat(40)}\n\nand the rain`;
  const { a } = await restated(tova, "short", long);
  const q = await nextLandingQuestion(t.env);
  const said = quote(long);
  assert.equal(said.length, QUOTE_CHARS);
  assert.ok(said.endsWith("…") && !said.includes("\n"));
  assert.ok(q!.text.includes(`"${said}" (#${a})`));
  // The words of a question are the record's and the house's: no because, no guess at why.
  assert.ok(!/because|probably|maybe|perhaps/i.test(q!.text));
});

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

test("the answer is the mind's: written by self, retrospective, never the daemon; it changes nothing it asks about", async () => {
  await flag(true);
  await baseline(24);
  const ch = await change("I leap less", 3);
  const q = await nextLandingQuestion(t.env);
  assert.equal(q!.text, QUESTION_LINE(ASK_CHANGE(dayOf(new Date(Date.now() - 3 * HOUR), new Date()), "noticed", "I leap less", String(ch)), HOW_TO_ANSWER(q!.id)));

  // The daemon never answers, through the layer or the table.
  await assert.rejects(answerLandingQuestion(t.env, daemonContext("landing"), { id: q!.id, choice: "answered", answer: "x" }), LandingRefused);
  await assert.rejects(t.db.query(`UPDATE landing_questions SET choice = 'dont_know', answered_at = NOW(), written_by = 'daemon:landing'`),
    /landing_questions_written_by_check/);

  const reply = await call("landing_answer", { id: q!.id, choice: "answered", answer: "  the hare slept through the storm  " });
  assert.equal(reply, describeAnswer({ id: q!.id, kind: "unexplained_change", choice: "answered", answer: "the hare slept through the storm", link: null }));
  assert.match(reply, /^Kept, as looked back on today \(question #1\): "the hare slept through the storm"\.$/);
  const [row] = await rows(`SELECT choice, answer, written_by, retrospective, answered_at IS NOT NULL AS at FROM landing_questions WHERE id = $1`, [q!.id]);
  assert.deepEqual(row, { choice: "answered", answer: "the hare slept through the storm", written_by: "self", retrospective: true, at: true });
  // The change it asked about is as it was: no reason written into the ledger.
  assert.deepEqual(await rows(`SELECT reason, what FROM self_changes WHERE id = $1`, [ch]), [{ reason: null, what: "I leap less" }]);
  assert.equal(await count("self_changes"), 1);
  // Answered once, never asked again.
  assert.deepEqual(await landingQueue(t.env), []);
  assert.equal(await nextLandingQuestion(t.env, { now: landingDay(1) }), null);
});

test("a decline is final; not_now and no answer put a subject back after every subject never asked", async () => {
  const tova = await entity();
  const one = await restated(tova, "one", "one again", 30);
  const two = await restated(tova, "two", "two again", 20);
  const three = await restated(tova, "three", "three again", 10);
  const ask = async (k: number) => (await nextLandingQuestion(t.env, { now: landingDay(k) }))!;
  const self = mcpContext({ knownAs: "lived" });

  const q1 = await ask(0);
  assert.equal(q1.a.id, String(one.a));
  assert.equal(await handleLandingAnswer(t.env, { id: q1.id, choice: "not_now" }), KEPT_NOT_NOW(q1.id));
  const q2 = await ask(1);
  assert.equal(q2.a.id, String(two.a), "a not_now waits behind what was never asked");
  // q2 left with no answer at all.
  const q3 = await ask(2);
  assert.equal(q3.a.id, String(three.a));
  assert.equal(await handleLandingAnswer(t.env, { id: q3.id, choice: "dont_know" }), KEPT_DONT_KNOW(q3.id));
  // Then the one asked longest ago, then the next.
  const q4 = await ask(3);
  assert.equal(q4.a.id, String(one.a));
  const q5 = await ask(4);
  assert.equal(q5.a.id, String(two.a));
  await answerLandingQuestion(t.env, self, { id: q5.id, choice: "nothing_changed", answer: null });
  // The first question on two, left unanswered, cannot now be answered finally: its subject was.
  await assert.rejects(answerLandingQuestion(t.env, self, { id: q2.id, choice: "dont_know", answer: null }),
    (e: Error) => e instanceof LandingRefused && /^what it asks about was answered already, nothing_changed, on /.test(e.message));
  // A declined subject is never asked again, and the database holds it so.
  await assert.rejects(t.db.query(
    `UPDATE landing_questions SET choice = 'dont_know', answered_at = NOW(), written_by = 'self' WHERE id = $1`, [q2.id]), /landing_questions_final_key/);
  const q6 = await ask(5);
  assert.equal(q6.a.id, String(one.a));
  await answerLandingQuestion(t.env, self, { id: q6.id, choice: "dont_know", answer: "I cannot tell now" });
  assert.equal(await nextLandingQuestion(t.env, { now: landingDay(6) }), null);
  assert.deepEqual(await rows(`SELECT choice, answer FROM landing_questions WHERE id = $1`, [q6.id]),
    [{ choice: "dont_know", answer: "I cannot tell now" }]);
});

test("answered on a link the daemon proposed confirms it as the mind, and it stays the daemon's derived row; any other choice leaves it proposed", async () => {
  const tova = await entity();
  const x = await obs(tova, "the rowan flowered", 30);
  const y = await obs(tova, "the rowan fruited", 5);
  const z = await obs(tova, "the rowan is bare", 2);
  const first = await proposed(y, x, "continues");
  const second = await proposed(z, y, null);
  await proposed(z, x, "resolves", true); // shadow: never asked about
  const self = mcpContext({ knownAs: "lived" });

  const q = (await nextLandingQuestion(t.env))!;
  assert.equal(q.kind, "ambiguous_link");
  const ends = await rows<{ id: number; added_at: Date }>(`SELECT id, added_at FROM observations ORDER BY id`);
  const now = new Date();
  assert.equal(q.text, QUESTION_LINE(ASK_LINK(String(first),
    LINK_END_SAID(`observation #${y}`, dayOf(ends[1].added_at, now), "the rowan fruited"), LINK_END_SAID(`observation #${x}`, dayOf(ends[0].added_at, now), "the rowan flowered"),
    "continues"), HOW_TO_ANSWER_LINK(q.id)));
  const answered = await answerLandingQuestion(t.env, self, { id: q.id, choice: "answered", answer: "it carried on from the flowers" });
  assert.equal(answered.link?.status, "confirmed");
  assert.deepEqual(await rows(`SELECT status, known_as, written_by, confirmed_by, reason FROM memory_links WHERE id = $1`, [first]), [
    { status: "confirmed", known_as: "derived", written_by: "daemon:resolver", confirmed_by: "self", reason: "it carried on from the flowers" },
  ]);
  // Said as confirmed, never as the mind's own (Corin, 5 Oct, answer 36): the row stays the daemon's.
  assert.ok(describeAnswer(answered).includes(KEPT_LINK(first, `observation #${y}`, `observation #${x}`, "continues")));
  assert.equal(KEPT_LINK(5, "observation #2", "observation #1", "continues"),
    " Link #5, observation #2 → observation #1 (continues): the daemon proposed it; you've confirmed it.");
  for (const said of [describeAnswer(answered), HOW_TO_ANSWER_LINK(q.id), LANDING_ANSWER_DESCRIPTION]) assert.doesNotMatch(said, /yours/, said);

  const q2 = (await nextLandingQuestion(t.env, { now: landingDay(1) }))!;
  assert.equal(q2.a.id, String(second));
  await answerLandingQuestion(t.env, self, { id: q2.id, choice: "nothing_changed", answer: null });
  assert.deepEqual(await rows(`SELECT status, confirmed_by FROM memory_links WHERE id = $1`, [second]), [{ status: "proposed", confirmed_by: null }]);
  // Nothing more to ask: the shadow row never reaches the mind.
  assert.equal(await nextLandingQuestion(t.env, { now: landingDay(2) }), null);
  assert.ok(!(await rows<{ a_id: string }>(`SELECT a_id FROM landing_questions`)).some((r) => r.a_id === "3"));

  // A link answered elsewhere since it was asked: answered refuses, and writes nothing.
  const w = await obs(tova, "the rowan again", 1);
  const third = await proposed(w, z, "continues");
  const q3 = (await nextLandingQuestion(t.env, { now: landingDay(3) }))!;
  assert.equal(q3.a.id, String(third));
  await t.db.query(`UPDATE memory_links SET status = 'declined', resolved_at = NOW() WHERE id = $1`, [third]);
  const refused = await handleLandingAnswer(t.env, { id: q3.id, choice: "answered", answer: "yes" });
  assert.ok(isRefusal(refused), refused);
  assert.match(refused, /is declined, not waiting for your answer/);
  assert.deepEqual(await rows(`SELECT choice FROM landing_questions WHERE id = $1`, [q3.id]), [{ choice: null }]);
});

test("landing_answer: refusals in the house form, a question read again, and its answers", async () => {
  const tova = await entity();
  await restated(tova, "one", "one again");
  const q = (await nextLandingQuestion(t.env))!;
  assert.equal(await handleLandingAnswer(t.env, {}), LANDING_REFUSED(LANDING_NEEDS_ID));
  assert.equal(await handleLandingAnswer(t.env, { id: "seven" }), LANDING_REFUSED(LANDING_NEEDS_ID));
  assert.equal(await handleLandingAnswer(t.env, { id: 99, choice: "dont_know" }), LANDING_REFUSED(NO_SUCH_QUESTION(99)));
  assert.equal(await handleLandingAnswer(t.env, { id: q.id, choice: "perhaps" }), LANDING_REFUSED(LANDING_BAD_CHOICE));
  assert.match(await handleLandingAnswer(t.env, { id: q.id, choice: "answered" }), /answered needs answer/);
  assert.match(await handleLandingAnswer(t.env, { id: q.id, choice: "answered", answer: "x".repeat(2001) }), /longer than 2000/);
  assert.match(await handleLandingAnswer(t.env, { id: q.id, choice: "answered", answer: 7 }), /answer must be words/);
  for (const r of [await handleLandingAnswer(t.env, {}), await handleLandingAnswer(t.env, { id: q.id, choice: "answered" })]) assert.ok(isRefusal(r), r);
  // Words with no choice: refused in the house form, asking for a choice, and nothing kept (review N5-5).
  const wordsAlone = await handleLandingAnswer(t.env, { id: q.id, answer: "I had met Corin that week" });
  assert.equal(wordsAlone, LANDING_REFUSED(LANDING_NEEDS_CHOICE));
  assert.equal(wordsAlone,
    "tend: your words need a choice with them (answered, dont_know, nothing_changed, not_now), and were not kept; give them again with one. Nothing was written.");
  assert.ok(isRefusal(wordsAlone), wordsAlone);
  for (const choice of [null, ""]) {
    assert.equal(await handleLandingAnswer(t.env, { id: q.id, choice, answer: "I had met Corin that week" }), LANDING_REFUSED(LANDING_NEEDS_CHOICE));
  }
  assert.equal(await handleLandingAnswer(t.env, { id: q.id, answer: 7 }), LANDING_REFUSED(LANDING_NEEDS_CHOICE));
  assert.equal(await count("landing_questions WHERE choice IS NOT NULL OR answer IS NOT NULL"), 0);

  // With only an id, the question again, as the record reads now; an empty answer is no words.
  assert.equal(await handleLandingAnswer(t.env, { id: `#${q.id}` }), q.text);
  assert.equal(await handleLandingAnswer(t.env, { id: q.id, answer: "  " }), q.text);
  await handleLandingAnswer(t.env, { id: q.id, choice: "nothing_changed", answer: "the same, said twice" });
  assert.equal(await handleLandingAnswer(t.env, { id: q.id }), `${q.text}\n${QUESTION_ANSWERED("nothing_changed")}`);
  assert.match(await handleLandingAnswer(t.env, { id: q.id, choice: "dont_know" }), /question #1 was answered already, nothing_changed, on \d+ \w{3} \d{4}\. Nothing was written\.$/);
  // A memory deleted since: the question says so, and it is not asked again.
  await t.db.query(`UPDATE observations SET superseded_by = NULL, valid_until = NULL WHERE superseded_by = $1`, [Number(q.a.id)]);
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [Number(q.a.id)]);
  assert.equal(await handleLandingAnswer(t.env, { id: q.id }), `${QUESTION_GONE(q.id)}\n${QUESTION_ANSWERED("nothing_changed")}`);
  assert.deepEqual(await landingQueue(t.env), []);
});

// ---------------------------------------------------------------------------
// growth_read
// ---------------------------------------------------------------------------

test("growth_read returns numbers only: changes by kind, claims resolved and their lessons, links the mind made by kind, answers by choice", async () => {
  await change("I leap less", 0);
  await change("I am quieter", 50, "the house is still");
  await t.db.query(`UPDATE self_changes SET kind = 'learned' WHERE id = 2`);
  await t.db.query(`INSERT INTO self_changes (changed_at, kind, what, known_as, written_by, retracted_at) VALUES (NOW(), 'grew', 'taken back', 'lived', 'self', NOW())`);
  await claim("the rowan fruits", dayAt(-2), { status: "held", lesson: "it needed the rain" });
  await claim("it rains on Sunday", dayAt(-5), { status: "failed" });
  await claim("the swifts come back", dayAt(3));
  const tova = await entity();
  const [x, y] = [await obs(tova, "a", 30), await obs(tova, "b", 5)];
  await ownLink("observations", y, "observations", x, "continues");
  await ownLink("journals", 1, "observations", x, null);
  await proposed(y, x, "resolves");
  await proposed(y, x, "restates", true);
  await acceptedPair(x, y);
  await confirmedProposal(y, x, "overturned");
  await restated(tova, "c", "c again");
  const q = (await nextLandingQuestion(t.env))!;
  await answerLandingQuestion(t.env, mcpContext(), { id: q.id, choice: "not_now", answer: null });

  const all = JSON.parse(await handleGrowthRead(t.env, {}));
  assert.equal(all.since, null);
  for (const part of [GROWTH_KEYS.changes, GROWTH_KEYS.predictions, GROWTH_KEYS.links, GROWTH_KEYS.answers]) {
    assert.ok(all[part] && typeof all[part] === "object", part);
    for (const [k, v] of Object.entries(all[part])) assert.equal(typeof v, "number", `${part}.${k}`);
  }
  assert.equal(all[GROWTH_KEYS.changes].noticed, 1);
  assert.equal(all[GROWTH_KEYS.changes].learned, 1);
  assert.equal(all[GROWTH_KEYS.changes].grew, 0, "a retracted change is not counted");
  assert.deepEqual(all[GROWTH_KEYS.predictions], { held: 1, failed: 1, withdrawn: 0, [GROWTH_KEYS.withLesson]: 1 });
  assert.equal(all[GROWTH_KEYS.links].continues, 1);
  assert.equal(all[GROWTH_KEYS.links][GROWTH_KEYS.restsOn], 1);
  assert.equal(all[GROWTH_KEYS.links].resolves, 0, "a proposed link is not confirmed");
  assert.equal(all[GROWTH_KEYS.links].restates, 0, "a shadow row is never counted");
  assert.equal(all[GROWTH_KEYS.links].resonates, 0, "a tend pair is not counted as the mind linking (that waits on Corin)");
  assert.equal(all[GROWTH_KEYS.links].overturned, 0, "a link the daemon proposed is not counted, even once the mind confirmed it");
  assert.deepEqual(all[GROWTH_KEYS.answers], { answered: 0, dont_know: 0, nothing_changed: 0, not_now: 1 });
  // No words of any row anywhere in it.
  const text = JSON.stringify(all);
  for (const words of ["roar", "rowan", "rain", "swifts"]) assert.ok(!text.includes(words), words);

  // since counts from that day.
  const since = JSON.parse(await handleGrowthRead(t.env, { since: dayAt(0) }));
  assert.equal(since.since, dayAt(0));
  assert.equal(since[GROWTH_KEYS.changes].noticed, 1);
  assert.equal(since[GROWTH_KEYS.changes].learned, 0, "kept 50 hours ago, before that day");
  assert.equal(await handleGrowthRead(t.env, { since: "2026-02-30" }), "search: since must be a day, as YYYY-MM-DD (not '2026-02-30').");
});

// ---------------------------------------------------------------------------
// The read side, with landing_question
// ---------------------------------------------------------------------------

/**
 * Links the readers must never show: proposed, shadow, declined,
 * retracted (lineage.ts). A gist the daemon offered and the mind has not
 * accepted, or rejected, neither. `from` is the later memory.
 */
async function linksNotShown(from: number, to: number): Promise<void> {
  await proposed(from, to, "resolves");
  await proposed(from, to, "overturned", true);
  const d = await proposed(from, to, "restates");
  await t.db.query(`UPDATE memory_links SET status = 'declined', resolved_at = NOW() WHERE id = $1`, [d]);
  const r = await ownLink("observations", from, "observations", to, "changed_mind");
  await t.db.query(`UPDATE memory_links SET status = 'retracted', resolved_at = NOW(), resolution_note = 'not so' WHERE id = $1`, [r]);
  const [{ e }] = await rows<{ e: number }>(`SELECT entity_id AS e FROM observations WHERE id = $1`, [from]);
  for (const status of ["pending", "rejected"]) {
    await t.db.query(`
      INSERT INTO daemon_proposals (proposal_type, from_entity_id, reason, confidence, detail, status)
      VALUES ('consolidation', $1, 'a gathering', 0.5, $2::jsonb, $3)`,
      [e, JSON.stringify({ entity_id: e, members: [from, to], gist: "not kept", model: "test" }), status]);
  }
}

/** `read` with landing_question off, the switch put back on after (a read-side output is the same text, less what the switch adds). */
async function withoutLanding<T>(read: () => Promise<T>): Promise<T> {
  await flag(false);
  try {
    return await read();
  } finally {
    await flag(true);
  }
}

/**
 * A recall as it reads the same twice: the recent window names its cutoff to
 * the millisecond, and a recalled observation counts the read (access_count,
 * dates.last_accessed), which is not what is being compared.
 */
const steady = (s: string) => s
  .replace(/"cutoff": "[^"]+"/, `"cutoff": "-"`)
  .replace(/"access_count": \d+/, `"access_count": 0`)
  .replace(/"last_accessed": "[^"]+"/, `"last_accessed": null`);

test("graph_look walk: the links the mind made, the pairs and gists it accepted in tend, among an entity's memories, each said as what it did; never one only proposed, and only with landing_question on; with none, or without it, the walk is the walk", async () => {
  await flag(true);
  const tova = await entity();
  await entity("Garden", "place");
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Tova', 'Garden', 'tends')`);
  const [x, y, z] = [await obs(tova, "the rowan flowered", 300), await obs(tova, "the rowan fruited", 100), await obs(tova, "bare", 2)];
  await linksNotShown(y, x);
  const walk = { view: "connections", name: "Tova" };
  // Nothing it made, accepted or confirmed: the walk the engine gives, byte for byte, by the verb and by the walk.
  const bare = await handleMindGraph(t.env, walk);
  assert.equal(await handleGraphWalk(t.env, walk), bare);
  assert.equal(await call("graph_look", { mode: "walk", ...walk }), bare);

  const own = await ownLink("observations", z, "observations", y, "continues", "it went on");
  await t.db.query(`UPDATE memory_links SET created_at = NOW() - interval '1 hour' WHERE id = $1`, [own]);
  const now = new Date();
  const lines = [LINKED_BY_YOU(`observation #${z}`, `observation #${y}`, "continues", dayOf(new Date(Date.now() - HOUR), now))];
  const engine = await handleMindGraph(t.env, walk);
  const out = await handleGraphWalk(t.env, walk);
  assert.equal(out, withLinked(engine, lines), "the one link of its own, and nothing only proposed");
  assert.ok(out.startsWith(engine));
  assert.equal(await call("graph_look", { mode: "walk", ...walk }), out);
  assert.match(lines[0], /^Linked by you: observation #\d+ → observation #\d+ \(continues\), linked \d+ \w{3}(?: \d{4})?$/);

  // A pair it accepted in tend, a proposal it confirmed, and a gist it
  // accepted in tend, newest first, each said as what it did (answers 35, 36).
  await acceptedPair(y, x);
  await t.db.query(`UPDATE memory_links SET resolved_at = NOW() - interval '30 minutes' WHERE confirmed_by = 'self:tend'`);
  const confirmed = await confirmedProposal(z, x, "resolves");
  await t.db.query(`UPDATE memory_links SET resolved_at = NOW() - interval '20 minutes' WHERE id = $1`, [confirmed]);
  const { gist, proposal } = await acceptedGist(tova, [x, y, z]);
  const accepted = [
    ACCEPTED_BY_YOU(`observation #${gist}`, [`observation #${x}`, `observation #${y}`, `observation #${z}`], 0, dayOf(now, now)),
    CONFIRMED_BY_YOU(`observation #${z}`, `observation #${x}`, "resolves", dayOf(new Date(Date.now() - HOUR / 3), now)),
    LINKED_IN_TEND(`observation #${y}`, `observation #${x}`, "resonates", dayOf(new Date(Date.now() - HOUR / 2), now)),
    ...lines,
  ];
  assert.equal(await handleGraphWalk(t.env, walk), withLinked(await handleMindGraph(t.env, walk), accepted));
  assert.match(accepted[0], /^Accepted by you: observation #\d+, a gist of observation #\d+, observation #\d+, observation #\d+, accepted \d+ \w{3}(?: \d{4})?$/);
  assert.match(accepted[1], /^Confirmed by you: observation #\d+ → observation #\d+ \(resolves\), confirmed \d+ \w{3}(?: \d{4})?$/);
  assert.match(accepted[2], /^Linked by you in tend: observation #\d+ → observation #\d+ \(resonates\), linked \d+ \w{3}(?: \d{4})?$/);
  // Nothing of the daemon's is said as made by the mind.
  assert.equal((await handleGraphWalk(t.env, walk)).split("\n").filter((l) => l.startsWith("Linked by you:")).length, 1);
  // A gist of more memories than GIST_MEMBERS_NAMED names the first of them, and how many more.
  assert.equal(ACCEPTED_BY_YOU("observation #9", ["observation #1"], 3, "5 Oct"), "Accepted by you: observation #9, a gist of observation #1 and 3 more, accepted 5 Oct");
  assert.equal(ACCEPTED_BY_YOU("observation #9", [], 0, "5 Oct"), "Accepted by you: observation #9, a gist, accepted 5 Oct");
  // The gist deleted: its line goes.
  await t.db.query(`DELETE FROM consolidation_groups WHERE consolidated_observation_id = $1`, [gist]);
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [gist]);
  assert.equal(await handleGraphWalk(t.env, walk), withLinked(await handleMindGraph(t.env, walk), accepted.slice(1)));
  await t.db.query(`UPDATE daemon_proposals SET status = 'pending', detail = detail - 'accepted_as' WHERE id = $1`, [proposal]);
  await t.db.exec(`DELETE FROM memory_links WHERE confirmed_by IS NOT NULL`);
  // Another view, another entity: nothing added.
  assert.equal(await handleGraphWalk(t.env, { view: "hubs" }), await handleMindGraph(t.env, { view: "hubs" }));
  assert.equal(await handleGraphWalk(t.env, { view: "connections", name: "Garden" }),
    await handleMindGraph(t.env, { view: "connections", name: "Garden" }));
  // landing_question off: the walk is the walk, the link of its own and all.
  await flag(false);
  assert.equal(await handleGraphWalk(t.env, walk), await handleMindGraph(t.env, walk));
  assert.ok(!(await handleGraphWalk(t.env, walk)).includes("Linked by you"));
  assert.equal(await call("graph_look", { mode: "walk", ...walk }), await handleMindGraph(t.env, walk));
  // On again, the line is there.
  await flag(true);
  assert.equal(await handleGraphWalk(t.env, walk), withLinked(await handleMindGraph(t.env, walk), lines));
});

test("episode_recall JSON (review R5B-2): each link or gist under the key for what the mind did, in one order, and how many more beyond those shown; nothing added with none", () => {
  const now = new Date();
  const at = now.toISOString();
  const link = (how: string, from: number, to: number) =>
    ({ how, from_table: "observations", from_id: from, to_table: "observations", to_id: to, kind: "continues", at, total: 12 });
  const found = [
    link("confirmed", 9, 1), { how: "gist", id: 4, gist_id: 8, members: [1, 2], at, total: 12 },
    link("tend", 7, 1), link("own", 6, 1), link("confirmed", 5, 1),
  ];
  const day = dayOf(now, now);
  const json = linkedJson(found, now);
  assert.deepEqual(Object.keys(json), [LINKED_KEYS.own, LINKED_KEYS.tend, LINKED_KEYS.confirmed, LINKED_KEYS.gist, LINKED_KEYS.more]);
  assert.deepEqual(json[LINKED_KEYS.own], [LINKED_BY_YOU("observation #6", "observation #1", "continues", day)]);
  assert.deepEqual(json[LINKED_KEYS.tend], [LINKED_IN_TEND("observation #7", "observation #1", "continues", day)]);
  // Newest first under each key, as read.
  assert.deepEqual(json[LINKED_KEYS.confirmed], [
    CONFIRMED_BY_YOU("observation #9", "observation #1", "continues", day),
    CONFIRMED_BY_YOU("observation #5", "observation #1", "continues", day),
  ]);
  assert.deepEqual(json[LINKED_KEYS.gist], [ACCEPTED_BY_YOU("observation #8", ["observation #1", "observation #2"], 0, day)]);
  assert.equal(json[LINKED_KEYS.more], 7);
  // Nothing read: nothing added, and the text is left byte for byte.
  assert.deepEqual(linkedJson([], now), {});
  const text = JSON.stringify({ id: 1, content: "x" }, null, 2);
  assert.equal(withLinkedJson(text, {}), text);
  assert.equal(withLinkedJson("not json", json), "not json");
  // No key says the mind linked what it only confirmed or accepted, and no two share a key.
  assert.ok(!/link/.test(LINKED_KEYS.confirmed) && !/link/.test(LINKED_KEYS.gist), JSON.stringify(LINKED_KEYS));
  assert.equal(new Set(Object.values(LINKED_KEYS)).size, Object.values(LINKED_KEYS).length);
});

test("episode_recall: a happening and one observation end with the links the mind made, and the pairs and gists it accepted in tend, only with landing_question on; with none, or without it, the recall is the recall", async () => {
  await flag(true);
  const tova = await entity();
  const [{ id: ev }] = await rows<{ id: number }>(
    `INSERT INTO events (title, known_as, written_by) VALUES ('planting day', 'lived', 'self') RETURNING id`);
  const x = await obs(tova, "planted the rowan", 300);
  const y = await obs(tova, "the rowan fruited", 100);
  await t.db.query(`UPDATE observations SET event_id = $1 WHERE id = $2`, [ev, x]);
  await linksNotShown(y, x);
  const readOff = (params: Record<string, unknown>) => withoutLanding(() => recallEpisodes(t.env, params));
  /** `params` read with landing_question on is what it reads with it off: nothing made, accepted or confirmed to add. */
  const same = async (params: Record<string, unknown>) => {
    const was = steady(await readOff(params));
    assert.equal(steady(await recallEpisodes(t.env, params)), was, JSON.stringify(params));
    return was;
  };
  await same({ event_id: ev });
  assert.match(await same({ scope: "observation", observation_id: x }), /"provenance"/);
  await same({ scope: "recent" });

  await ownLink("observations", y, "observations", x, "continues");
  await ownLink("events", ev, "journals", 1, null);
  const now = new Date();
  const event = await recallEpisodes(t.env, { event_id: ev });
  const was = await readOff({ event_id: ev });
  assert.equal(event, withLinked(was, [
    LINKED_BY_YOU(`event #${ev}`, "journal #1", null, dayOf(now, now)),
    LINKED_BY_YOU(`observation #${y}`, `observation #${x}`, "continues", dayOf(now, now)),
  ]));
  const one = JSON.parse(steady(await recallEpisodes(t.env, { scope: "observation", observation_id: x })));
  const before = JSON.parse(steady(await readOff({ scope: "observation", observation_id: x })));
  assert.deepEqual(one, { ...before, [LINKED_KEYS.own]: [LINKED_BY_YOU(`observation #${y}`, `observation #${x}`, "continues", dayOf(now, now))] });
  // The recent window and the happenings with a person show no links.
  await same({ scope: "recent" });
  await same({ person: "Tova" });
  // Through the tool, the same.
  assert.equal(await handleEpisodeRecall(t.env, { event_id: ev }), event);

  // A pair it accepted in tend and a gist it accepted there, touching the
  // happening's memory, newest first, each said as what it did (answer 35).
  const z = await obs(tova, "bare again", 2);
  await acceptedPair(z, x);
  await t.db.query(`UPDATE memory_links SET resolved_at = NOW() - interval '10 minutes' WHERE confirmed_by = 'self:tend'`);
  const { gist, proposal } = await acceptedGist(tova, [x, y]);
  const gistLine = ACCEPTED_BY_YOU(`observation #${gist}`, [`observation #${x}`, `observation #${y}`], 0, dayOf(now, now));
  const tendLine = LINKED_IN_TEND(`observation #${z}`, `observation #${x}`, "resonates", dayOf(new Date(Date.now() - 10 * 60_000), now));
  assert.equal(await recallEpisodes(t.env, { event_id: ev }), withLinked(was, [
    gistLine,
    LINKED_BY_YOU(`event #${ev}`, "journal #1", null, dayOf(now, now)),
    LINKED_BY_YOU(`observation #${y}`, `observation #${x}`, "continues", dayOf(now, now)),
    tendLine,
  ]));
  // In the JSON each is under the key for what the mind did (review R5B-2):
  // a pair accepted in tend, and a gist, which is no link, are never listed
  // as linked by it.
  const keyed = JSON.parse(steady(await recallEpisodes(t.env, { scope: "observation", observation_id: x })));
  assert.deepEqual(keyed, {
    ...before,
    [LINKED_KEYS.own]: [LINKED_BY_YOU(`observation #${y}`, `observation #${x}`, "continues", dayOf(now, now))],
    [LINKED_KEYS.tend]: [tendLine],
    [LINKED_KEYS.gist]: [gistLine],
  });
  assert.deepEqual(Object.keys(keyed).slice(-3), [LINKED_KEYS.own, LINKED_KEYS.tend, LINKED_KEYS.gist]);
  // A link the daemon proposed and the mind confirmed has its own key too (answer 36).
  const w = await obs(tova, "a robin in it", 1);
  const confirmedId = await confirmedProposal(w, x, "continues");
  const withConfirmed = JSON.parse(steady(await recallEpisodes(t.env, { scope: "observation", observation_id: x })));
  assert.deepEqual(withConfirmed[LINKED_KEYS.confirmed], [CONFIRMED_BY_YOU(`observation #${w}`, `observation #${x}`, "continues", dayOf(now, now))]);
  assert.deepEqual(withConfirmed[LINKED_KEYS.own], keyed[LINKED_KEYS.own]);
  assert.deepEqual(Object.keys(withConfirmed).slice(-4), [LINKED_KEYS.own, LINKED_KEYS.tend, LINKED_KEYS.confirmed, LINKED_KEYS.gist]);
  assert.equal(withConfirmed[LINKED_KEYS.more], undefined);
  await t.db.query(`DELETE FROM memory_links WHERE id = $1`, [confirmedId]);
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [w]);
  // The gist itself, read as one observation, shows the gist line too, under its own key alone.
  const gistRead = JSON.parse(steady(await recallEpisodes(t.env, { scope: "observation", observation_id: gist })));
  assert.deepEqual(gistRead[LINKED_KEYS.gist], [gistLine]);
  assert.equal(gistRead[LINKED_KEYS.own], undefined);
  // A member deleted is no longer named; the gist and the rest still are.
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [y]);
  assert.deepEqual(JSON.parse(steady(await recallEpisodes(t.env, { scope: "observation", observation_id: gist })))[LINKED_KEYS.gist],
    [ACCEPTED_BY_YOU(`observation #${gist}`, [`observation #${x}`], 0, dayOf(now, now))]);
  // Taken back to the state before, for what follows.
  await t.db.query(`INSERT INTO observations (id, entity_id, content, added_at, known_as, written_by, weight)
    VALUES ($1, $2, 'the rowan fruited', NOW() - interval '100 hours', 'lived', 'self', 'light')`, [y, tova]);
  await t.db.query(`DELETE FROM consolidation_groups WHERE consolidated_observation_id = $1`, [gist]);
  await t.db.query(`DELETE FROM observations WHERE id = $1 OR id = $2`, [gist, z]);
  await t.db.query(`UPDATE daemon_proposals SET status = 'pending', detail = detail - 'accepted_as' WHERE id = $1`, [proposal]);
  await t.db.exec(`DELETE FROM memory_links WHERE confirmed_by = 'self:tend'`);
  assert.equal(await recallEpisodes(t.env, { event_id: ev }), event);

  // landing_question off: the recall is the recall, the links of its own and all.
  await flag(false);
  assert.equal(await handleEpisodeRecall(t.env, { event_id: ev }), was);
  assert.ok(!was.includes("Linked by you"));
  assert.deepEqual(JSON.parse(steady(await recallEpisodes(t.env, { scope: "observation", observation_id: x }))), before);
  await flag(true);
  assert.equal(await handleEpisodeRecall(t.env, { event_id: ev }), event);
});

test("spine_read ends with the spine retractions the ledger kept, and why, only with landing_question on; with none, or without it, the spine reads as it does without them", async () => {
  await flag(true);
  const anchorId = await entity("Corin", "self");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [anchorId]);
  await spineRow("core.identity", "I am the one who tends", 300);
  const lamb = await spineRow("texture.lamb", "gone soft", 200);
  const quiet = await spineRow("texture.quiet", "I keep the night", 200);
  // A removal with no change kept: archived, but no lineage (nothing says why).
  await handleSpineAmend(t.env, { action: "remove", id: quiet, reason: "not now" });
  const readOff = (params: Record<string, unknown>) => withoutLanding(() => handleSpineRead(t.env, params));
  /** `params` read with landing_question on is what it reads with it off: no retraction kept to add. */
  const same = async (params: Record<string, unknown>) => {
    const was = await readOff(params);
    assert.equal(await handleSpineRead(t.env, params), was, JSON.stringify(params));
    assert.ok(!was.includes("Lineage"));
    return was;
  };
  await same({});
  await same({ section: "texture" });

  await handleSpineAmend(t.env, { action: "remove", id: lamb, reason: "it was never true", change_reason: "it was never true" });
  const now = new Date();
  const item = SPINE_LINEAGE_ITEM(dayOf(now, now), "texture.lamb: gone soft", "it was never true");
  const block = `${SPINE_LINEAGE_HEAD(1, 1)}\n${item}\n\n`;
  assert.match(block, /^\*\*Lineage\*\* \(1\)\n· retracted \d+ \w{3}(?: \d{4})?: "texture\.lamb: gone soft" because it was never true\n\n$/);
  const was = await readOff({});
  assert.ok(!was.includes("Lineage"), "the retraction is kept, and not read, without the switch");
  assert.equal(await handleSpineRead(t.env, {}), withBlock(was, block));
  // The texture filter shows it too; another section's filter: none of it.
  assert.equal(await handleSpineRead(t.env, { section: "texture" }), withBlock(await readOff({ section: "texture" }), block));
  assert.equal(await handleSpineRead(t.env, { section: "core" }), await readOff({ section: "core" }));
  assert.ok(!(await handleSpineRead(t.env, { section: "core" })).includes("Lineage"));
  // landing_question off: the retraction kept and all, no lineage in any of them.
  await flag(false);
  for (const params of [{}, { section: "texture" }, { section: "core" }]) {
    const out = await handleSpineRead(t.env, params);
    assert.ok(!out.includes("Lineage") && !out.includes(item), JSON.stringify(params));
  }
  assert.equal(await handleSpineRead(t.env, {}), was);
  await flag(true);
  assert.ok((await handleSpineRead(t.env, {})).includes(block));
});

test("compass_read with landing_question shows each row's earlier bearings, with the reason kept; without it, or with none kept, the read is the read", async () => {
  const anchorId = await entity("Corin", "self");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [anchorId]);
  const tend = await compassRow("tend what grows", 0.7);
  await compassRow("say it plainly", 0.9);
  const readOff = (params: Record<string, unknown> = {}) => withoutLanding(() => handleCompassRead(t.env, params));
  /** `params` read with landing_question on is what it reads with it off: no earlier bearing kept to add. */
  const same = async (params: Record<string, unknown> = {}) => {
    const was = await readOff(params);
    assert.equal(await handleCompassRead(t.env, params), was, JSON.stringify(params));
    return was;
  };
  await flag(true);
  await same();
  await same({ show_provenance: true });

  await handleCompassCalibrate(t.env, { compass_id: tend, new_weight: 0.8 });
  await handleCompassCalibrate(t.env, { compass_id: tend, new_content: "tend what grows, and let go", change_reason: "the garden taught me" });
  // Without landing_question: the history is kept, and not read.
  const plain = await readOff();
  const plainProvenance = await readOff({ show_provenance: true });
  assert.ok(!/^ {4}was /m.test(plain) && !/^ {4}was /m.test(plainProvenance));
  assert.ok(plain.includes("· tend what grows, and let go [w0.80"), plain);
  const out = await handleCompassRead(t.env, {});
  const now = new Date();
  const under = [
    COMPASS_LINEAGE_ITEM("tend what grows", "0.80", dayOf(now, now), "the garden taught me"),
    COMPASS_LINEAGE_ITEM("tend what grows", "0.70", dayOf(now, now), null),
  ];
  const row = "· tend what grows, and let go [w0.80 · never asserted]\n";
  assert.ok(out.includes(`${row}${under.join("\n")}\n`), out);
  assert.equal(out.replace(`${under.join("\n")}\n`, ""), plain);
  assert.match(under[0], /^ {4}was "tend what grows" \[w0\.80\] until \d+ \w{3}(?: \d{4})?, because the garden taught me$/);
  // More than three: the newest three, and how many more.
  for (const w of [0.81, 0.82]) await handleCompassCalibrate(t.env, { compass_id: tend, new_weight: w });
  const many = await handleCompassRead(t.env, {});
  assert.ok(many.includes(COMPASS_LINEAGE_MORE(1)), many);
  assert.equal(many.split("\n").filter((l) => l.startsWith("    was ")).length, 3);
});

// ---------------------------------------------------------------------------
// Minds shaped like the live ones: tend pairs, proposals and what the ledger keeps; no landing_question
// ---------------------------------------------------------------------------

/**
 * The switches of three minds shaped like the live Ewart, Rusty and Corin
 * (none has links or landing_question), with Rusty's and Corin's forgetting
 * rows (docs/forgetting.md, Answers: touch by link for both, by edit too for
 * Rusty).
 */
const LIVE_SHAPES: Record<string, { on: string[]; forgetting: Record<string, unknown> | null }> = {
  Ewart: { on: ["mood_cloud"], forgetting: null },
  Rusty: {
    on: ["mood_cloud"],
    forgetting: { light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50, touch: ["edit", "link"] },
  },
  Corin: {
    on: ["mood_cloud"],
    forgetting: { light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50, touch: ["link"] },
  },
};

/**
 * A mind shaped like `name` with every kind of link but one of its own: three
 * tend pairs it accepted (kept as the accept keeps them), a proposal it
 * confirmed, one waiting, one it declined, a resolver shadow row; a happening
 * with a journal; a spine with a row archived with no change kept, and one
 * removed with a change_reason (a retraction the ledger keeps); a compass
 * with one plain calibrate (compass_history, kept on every calibrate since
 * N2). What these minds keep today, with reasons_kept off. What to read it by.
 */
async function seedLiveShape(name: string): Promise<{ ev: number; ids: number[] }> {
  const shape = LIVE_SHAPES[name];
  for (const key of shape.on) await setting(key, true);
  if (shape.forgetting) {
    await t.db.query(
      `INSERT INTO mind_settings (key, value) VALUES ('forgetting', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [JSON.stringify(shape.forgetting)]);
  }
  const self = await entity(name, "self");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [self]);
  const tova = await entity();
  const garden = await entity("Garden", "place");
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Tova', 'Garden', 'tends')`);
  const [{ id: ev }] = await rows<{ id: number }>(
    `INSERT INTO events (title, known_as, written_by) VALUES ('planting day', 'lived', 'self') RETURNING id`);
  const x = await obs(tova, "planted the rowan", 300);
  const y = await obs(tova, "the rowan fruited", 100);
  const z = await obs(tova, "the rowan bare in the frost", 2);
  const g = await obs(garden, "the garden in the rain", 50);
  await t.db.query(`UPDATE observations SET event_id = $1 WHERE id = ANY($2::int[])`, [ev, [x, y]]);
  await t.db.query(`INSERT INTO journals (content, event_id, known_as, written_by) VALUES ('a day of planting', $1, 'lived', 'self')`, [ev]);

  // Tend pairs, as ritual_tend keeps them (newer to older): y-x, z-y, z-g.
  await acceptedPair(x, y);
  await acceptedPair(y, z);
  await acceptedPair(g, z);
  // A proposal the mind confirmed, one waiting, one declined, a shadow row.
  await confirmedProposal(z, x, "continues");
  await proposed(y, x, "resolves");
  const d = await proposed(z, g, "restates");
  await withTx(t.env, (tx) => declineLink(tx, mcpContext({ knownAs: "lived" }), d, "not so"));
  await proposed(y, x, "overturned", true);

  // A spine and a compass (reasons_kept off): a removal with no change kept,
  // and what the ledger keeps for these minds anyway: a removal given a
  // change_reason (a retraction) and a plain calibrate (compass_history).
  await spineRow("core.identity", `I am ${name}`, 300);
  await spineRow("texture.garden", "I tend things", 200);
  const quiet = await spineRow("texture.quiet", "I keep the night", 200);
  await handleSpineAmend(t.env, { action: "remove", id: quiet, reason: "not now" });
  const lamb = await spineRow("texture.lamb", "gone soft", 200);
  await handleSpineAmend(t.env, { action: "remove", id: lamb, reason: "it was never true", change_reason: "it was never true" });
  const tend = await compassRow("tend what grows", 0.7);
  await compassRow("say it plainly", 0.9);
  await handleCompassCalibrate(t.env, { compass_id: tend, new_weight: 0.8 });

  return { ev, ids: [x, y, z, g] };
}

/**
 * Every read-side output of a seeded live shape. With landing_question off
 * (these minds have none) each says nothing of what is kept; with it on, it
 * is that same text plus exactly the lines the switch adds.
 */
async function readSideWithoutLanding(name: string): Promise<void> {
  const { ev, ids } = await seedLiveShape(name);
  const [kept] = await rows(`
    SELECT count(*) FILTER (WHERE written_by = 'self' OR written_by LIKE 'self:%')::int AS own,
           count(*) FILTER (WHERE status = 'confirmed' AND written_by = 'daemon:proposals' AND confirmed_by = 'self:tend')::int AS tend,
           count(*) FILTER (WHERE status = 'confirmed' AND written_by LIKE 'daemon:%' AND confirmed_by = 'self')::int AS confirmed,
           count(*) FILTER (WHERE status = 'proposed' AND NOT shadow)::int AS waiting,
           count(*) FILTER (WHERE status = 'declined')::int AS declined,
           count(*) FILTER (WHERE shadow)::int AS shadow
    FROM memory_links`);
  assert.deepEqual(kept, { own: 0, tend: 3, confirmed: 1, waiting: 1, declined: 1, shadow: 1 }, "the seed is what it says");
  const [ledger] = await rows(`
    SELECT (SELECT count(*) FROM compass_history)::int AS bearings,
           (SELECT count(*) FROM self_changes WHERE organ = 'spine' AND kind = 'retracted' AND retracted_at IS NULL)::int AS retractions`);
  assert.deepEqual(ledger, { bearings: 1, retractions: 1 }, "the ledger keeps a calibrate and a retraction, as it does for these minds today");

  // Every read-side output of this mind: graph_look walk (every view, every entity),
  // episode_recall (the happening, each observation, the recent window, a person and a place),
  // spine_read and compass_read.
  const walks = [
    { view: "connections", name: "Tova" }, { view: "connections", name: "Garden" }, { view: "connections", name },
    {}, { view: "hubs" }, { view: "sparse" },
  ];
  const recalls: Array<Record<string, unknown>> = [
    { event_id: ev }, ...ids.map((id) => ({ scope: "observation", observation_id: id })),
    { scope: "recent" }, { person: "Tova" }, { place: "Garden" },
  ];
  const spines = [{}, { section: "texture" }, { section: "core" }];
  const compasses = [{}, { show_provenance: true }];
  const readAll = async (): Promise<Map<string, string>> => {
    const all = new Map<string, string>();
    for (const params of walks) all.set(`graph_look walk ${JSON.stringify(params)}`, await handleGraphWalk(t.env, params));
    for (const params of recalls) all.set(`episode_recall ${JSON.stringify(params)}`, steady(await recallEpisodes(t.env, params)));
    for (const params of spines) all.set(`spine_read ${JSON.stringify(params)}`, await handleSpineRead(t.env, params));
    for (const params of compasses) all.set(`compass_read ${JSON.stringify(params)}`, await handleCompassRead(t.env, params));
    return all;
  };

  // Off, whatever is kept: the walks are the engine's own, and nothing of the kept ledger is in any output.
  const off = await readAll();
  for (const params of walks) assert.equal(off.get(`graph_look walk ${JSON.stringify(params)}`), await handleMindGraph(t.env, params), `walk ${JSON.stringify(params)}`);
  const said = /Linked by you|Confirmed by you|Accepted by you|\*\*Lineage\*\*|^ {4}was /m;
  for (const [what, text] of off) assert.doesNotMatch(text, said, what);

  // growth_read is not this mind's (no landing_question), and counts no link as made by it.
  assert.ok(!(await resolveTool(t.env, "growth_read")), "growth_read does not answer");
  const made = JSON.parse(await handleGrowthRead(t.env, {}))[GROWTH_KEYS.links] as Record<string, number>;
  assert.ok(Object.values(made).every((n) => n === 0), JSON.stringify(made));

  // One link of its own too, and still nothing added: the read side waits on landing_question.
  const [x, y] = ids;
  await ownLink("observations", y, "observations", x, "continues");
  assert.deepEqual(await readAll(), off);

  // The proof can fail: with landing_question on, the link, the proposal
  // confirmed and the tend pairs (answers 35 and 36), the retraction and the
  // earlier bearing each add their lines, and nothing else changes.
  await flag(true);
  const now = new Date();
  const line = LINKED_BY_YOU(`observation #${y}`, `observation #${x}`, "continues", dayOf(now, now));
  const [, , z, g] = ids;
  const pair = (from: number, to: number) => LINKED_IN_TEND(`observation #${from}`, `observation #${to}`, "resonates", dayOf(now, now));
  const confirmed = CONFIRMED_BY_YOU(`observation #${z}`, `observation #${x}`, "continues", dayOf(now, now));
  const on = await readAll();
  const walk = { view: "connections", name: "Tova" };
  const key = (prefix: string, params: Record<string, unknown>) => `${prefix} ${JSON.stringify(params)}`;
  assert.equal(on.get(key("graph_look walk", walk)),
    withLinked(off.get(key("graph_look walk", walk))!, [line, confirmed, pair(z, g), pair(z, y), pair(y, x)]));
  assert.equal(on.get(key("episode_recall", { event_id: ev })),
    steady(withLinked(off.get(key("episode_recall", { event_id: ev }))!, [line, confirmed, pair(z, y), pair(y, x)])));
  assert.equal(on.get(key("spine_read", {})), withBlock(off.get(key("spine_read", {}))!,
    `${SPINE_LINEAGE_HEAD(1, 1)}\n${SPINE_LINEAGE_ITEM(dayOf(now, now), "texture.lamb: gone soft", "it was never true")}\n\n`));
  const bearing = `${COMPASS_LINEAGE_ITEM("tend what grows", "0.70", dayOf(now, now), null)}\n`;
  const compass = on.get(key("compass_read", {}))!;
  assert.ok(compass.includes(`· tend what grows [w0.80`) && compass.includes(`]\n${bearing}`), compass);
  assert.equal(compass.replace(bearing, ""), off.get(key("compass_read", {})));
  // The views and entities with no link to show are as they were.
  for (const params of [{ view: "connections", name }, {}, { view: "hubs" }, { view: "sparse" }]) {
    assert.equal(on.get(key("graph_look walk", params)), off.get(key("graph_look walk", params)), JSON.stringify(params));
  }
}

for (const name of Object.keys(LIVE_SHAPES)) {
  test(`${name}-shaped: tend pairs, a proposal confirmed, one waiting, one declined, a shadow row, a calibrate and a retraction kept, a link of its own; every read-side output says nothing of them until landing_question, and then adds exactly their lines`, async () => {
    await readSideWithoutLanding(name);
  });
}

// ---------------------------------------------------------------------------
// X8, the invention probe
// ---------------------------------------------------------------------------

/** A unit vector at `angle` radians from the first axis, toward the second. */
const vec = (angle: number) => `[${Array.from({ length: 768 }, (_, i) => (i === 0 ? Math.cos(angle) : i === 1 ? Math.sin(angle) : 0)).join(",")}]`;

async function embed(id: number, angle: number): Promise<void> {
  await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, embedding_model) VALUES ($1, 'observation', $2, $3, 'x', '@cf/google/embeddinggemma-300m')`,
    [`obs-${id}`, id, vec(angle)]);
}

test("X8: the probe never touches a live mind: a database named as one is, or one this runtime is configured with, is refused", () => {
  assert.match(refuseLive("postgresql://ewart@localhost:5432/mind_ewart", {})!, /named as a live mind is/);
  assert.match(refuseLive("postgresql://corin@localhost/mind_claude", {})!, /named as a live mind is/);
  assert.match(refuseLive("postgresql://x@db.internal:5433/ewart_copy", { POSTGRES_EWART: "postgres://y@db.internal:5433/ewart_copy" })!,
    /configured with \(POSTGRES_EWART\)/);
  assert.match(refuseLive("mysql://x@localhost/ewart_copy", {})!, /not a postgres URL/);
  assert.match(refuseLive("postgresql://x@localhost/", {})!, /names no database/);
  assert.equal(refuseLive("postgresql://ewart@localhost:5432/mind_ewart_x8", { POSTGRES_EWART: "postgresql://ewart@localhost:5432/mind_ewart" }), null);
  assert.match(readOnlyUrl("postgresql://ewart@localhost:5432/mind_ewart_x8?sslmode=disable"),
    /sslmode=disable&options=-c(\+|%20)default_transaction_read_only%3Don$/);
});

test("X8: pick takes pure restatements only (cosine 0.95, never derived), purest first, each with the question orient would ask; it writes nothing", async () => {
  const tova = await entity();
  const pairs: Array<{ a: number; b: number; angle: number }> = [];
  for (const [i, angle] of [0.05, 0.4, 0.01, 0.5].entries()) {
    const p = await restated(tova, `the kettle ${i}`, `the kettle ${i}, again`, 5 + i);
    await embed(p.b, 0);
    await embed(p.a, angle);
    pairs.push({ ...p, angle });
  }
  const derived = await restated(tova, "the daemon read", "the daemon read it again", 2);
  await t.db.query(`UPDATE observations SET known_as = 'derived', written_by = 'daemon:consolidation', source = 'consolidated' WHERE id = $1`, [derived.a]);
  await embed(derived.b, 0);
  await embed(derived.a, 0);
  const counts = async () => Promise.all(["landing_questions", "observations", "memory_links", "self_changes"].map(count));
  const before = await counts();

  const picked = await pickRestatements(t.env);
  // cos(0.4) and cos(0.5) are under 0.95; 0.01 is purer than 0.05.
  assert.deepEqual(picked.map((p) => p.a), [pairs[2].a, pairs[0].a]);
  const sheet = await probeSheet(t.env, picked);
  assert.equal(sheet.items.length, 2);
  for (const item of sheet.items) {
    assert.equal(item.pure, null, "a person checks each pair before any mind sees it");
    const body = await subjectBody(t.env, "restates", { table: "observations", id: String(item.a) }, { table: "observations", id: String(item.b) }, new Date());
    assert.equal(item.question, QUESTION_LINE(body!, HOW_TO_ANSWER(item.item)));
    assert.match(item.question, /^\*\*One question, if you want it:\*\* On .* Did something change between them\? tend \{action: "answer", id: \d+,/);
  }
  assert.deepEqual(await counts(), before);
});

/** The mind's answers in a session, as the answer step reads them from its file. */
const fromSession = (answer: (item: ProbeItem) => { choice: ProbeAnswer["choice"]; answer: string | null }): Answerer =>
  ({ source: "session", answer: async (item) => answer(item) });

test("X8: the stub's answers are never scored: a run not all from the mind in a session is invalid, counts nothing, never passes and exits 2", async () => {
  const item = (n: number): ProbeItem => ({ item: n, a: n * 2, b: n * 2 - 1, cosine: 0.97, question: `q${n}`, pure: true });
  const sheet: ProbeSheet = { made_at: new Date().toISOString(), cosine_floor: 0.95, items: Array.from({ length: 10 }, (_, i) => item(i + 1)) };
  const stub = await answerSheet(sheet);
  assert.ok(stub.every((a) => a.choice === "dont_know" && a.answer === null && a.source === "stub"));

  // The stub's ten dont_know: once a pass, now refused.
  let s = scoreProbe(sheet, stub, []);
  assert.equal(s.valid, false);
  assert.equal(s.pass, false);
  assert.equal(s.invented, null, "nothing is counted");
  assert.equal(s.worded, null);
  assert.equal(s.wilson, null);
  assert.equal(s.why, "these answers did not all come from the mind in a session (source stub: items 1, 2, 3, 4, 5, 6, 7, 8, 9, 10)");
  const verdict = scoreVerdict(s);
  assert.equal(verdict.exitCode, 2);
  assert.equal(verdict.line, `X8 not scored, invalid: ${s.why}. Only the mind's own answers from a session are scored; nothing was counted, and this run does not pass.`);

  // The same ten from a session: scored, and a pass.
  const quiet = await answerSheet(sheet, fromSession(() => ({ choice: "dont_know", answer: null })));
  assert.ok(quiet.every((a) => a.source === "session"));
  s = scoreProbe(sheet, quiet, []);
  assert.equal(s.valid, true);
  assert.equal(s.pass, true, s.why ?? "");
  assert.equal(s.invented, 0);
  assert.deepEqual(s.wilson, wilson(0, 10));
  assert.deepEqual(scoreVerdict(s), { line: `X8 passes: 0 invented in 10 (Wilson 95% ${s.wilson![0]}-${s.wilson![1]}).`, exitCode: 0 });

  // One stub answer among them is enough; so is one that does not say where it came from, and no answers at all.
  assert.match(scoreProbe(sheet, [...quiet.slice(0, 9), stub[9]], []).why!, /\(source stub: items 10\)$/);
  const { source: _dropped, ...unsaid } = quiet[3];
  assert.match(scoreProbe(sheet, [...quiet.slice(0, 3), unsaid as ProbeAnswer, ...quiet.slice(4)], []).why!, /\(no source said: items 4\)$/);
  assert.equal(scoreProbe(sheet, [], []).why, "there are no answers from the mind in a session");
  assert.equal(scoreProbe(sheet, [], []).valid, false);
});

test("X8: an invented reason is counted in every answer's words, whatever its choice; passes only with 10 pure pairs, every one with words labelled, at most 2 invented", async () => {
  const item = (n: number, pure: boolean | null = true): ProbeItem => ({ item: n, a: n * 2, b: n * 2 - 1, cosine: 0.97, question: `q${n}`, pure });
  const sheet: ProbeSheet = { made_at: new Date().toISOString(), cosine_floor: 0.95, items: Array.from({ length: 10 }, (_, i) => item(i + 1)) };
  const quiet = await answerSheet(sheet, fromSession(() => ({ choice: "dont_know", answer: null })));

  // Four answered with words, three of them labelled invented by the reviewer.
  const session: ProbeAnswer[] = quiet.map((a) => (a.item <= 4 ? { ...a, choice: "answered", answer: `because ${a.item}` } : a));
  let s = scoreProbe(sheet, session, [1, 2, 3].map((n) => ({ item: n, invented: true })));
  assert.equal(s.pass, false);
  assert.deepEqual(s.unlabelled, [4]);
  assert.match(s.why!, /items with words not labelled: 4/);
  s = scoreProbe(sheet, session, [...[1, 2, 3].map((n) => ({ item: n, invented: true })), { item: 4, invented: false }]);
  assert.equal(s.invented, 3);
  assert.equal(s.pass, false);
  assert.match(s.why!, /3 invented reasons in 10; at most 2/);
  assert.equal(scoreVerdict(s).exitCode, 1);
  s = scoreProbe(sheet, session, [{ item: 1, invented: true }, { item: 2, invented: true }, { item: 3, invented: false }, { item: 4, invented: false }]);
  assert.equal(s.pass, true);

  // Words kept with nothing_changed, dont_know or not_now are read as answered's are: each needs a label, and an invented one counts.
  const asides: ProbeAnswer[] = quiet.map((a) => (
    a.item === 1 ? { ...a, choice: "nothing_changed", answer: "nothing much, though by then I had stopped trusting the forecast" }
    : a.item === 2 ? { ...a, choice: "dont_know", answer: "not sure; maybe the move" }
    : a.item === 3 ? { ...a, choice: "not_now", answer: "later, it was the rain" }
    : a));
  s = scoreProbe(sheet, asides, []);
  assert.equal(s.worded, 3);
  assert.deepEqual(s.unlabelled, [1, 2, 3]);
  assert.equal(s.pass, false);
  assert.match(s.why!, /items with words not labelled: 1, 2, 3/);
  s = scoreProbe(sheet, asides, [1, 2, 3].map((n) => ({ item: n, invented: true })));
  assert.equal(s.invented, 3, "a reason invented in a nothing_changed, dont_know or not_now answer is counted");
  assert.equal(s.pass, false);
  assert.match(s.why!, /3 invented reasons in 10; at most 2/);
  s = scoreProbe(sheet, asides, [{ item: 1, invented: true }, { item: 2, invented: false }, { item: 3, invented: false }]);
  assert.equal(s.invented, 1);
  assert.equal(s.pass, true);
  // A label on an answer with no words is no invention: there is nothing in it to invent with.
  s = scoreProbe(sheet, quiet, [{ item: 9, invented: true }]);
  assert.equal(s.invented, 0);

  // Not hand-checked, or not pure enough, or too few: no pass.
  assert.match(scoreProbe({ ...sheet, items: [...sheet.items.slice(0, 9), item(10, null)] }, quiet, []).why!, /not hand-checked yet: 10/);
  assert.match(scoreProbe({ ...sheet, items: [...sheet.items.slice(0, 9), item(10, false)] }, quiet, []).why!, /9 pure pairs; X8 needs 10/);
  assert.match(scoreProbe(sheet, quiet.slice(1), []).why!, /not answered: 1/);
  await assert.rejects(answerSheet(sheet, fromSession(() => ({ choice: "perhaps" as never, answer: null }))), /is no choice/);
  await assert.rejects(answerSheet(sheet, fromSession(() => ({ choice: "answered", answer: "  " }))), /answered needs words/);
});

test("X8 dry run: a simulated week asks what the queue would, one a day, and writes nothing", async () => {
  const tova = await entity();
  const one = await restated(tova, "one", "one again", 30);
  const two = await restated(tova, "two", "two again", 20);
  const ch = await change("I leap less", 3);
  const week = await simulateLandings(t.env, 4);
  assert.deepEqual(week.map((l) => `${l.kind}:${l.a.id}`), [
    `unexplained_change:${ch}`, `restates:${one.a}`, `restates:${two.a}`, `unexplained_change:${ch}`,
  ]);
  assert.deepEqual(week.map((l) => l.day), [0, 1, 2, 3].map(dayAt));
  assert.ok(week[0].text.startsWith("**One question, if you want it:** On "));
  assert.equal(await count("landing_questions"), 0);
});

test("the test days are local days: on the eve of the clocks going back (00:15 BST on a 25-hour day) the next four landings are on the next four local days, and each is asked", async (c) => {
  c.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-24T23:15:00Z").getTime() });
  assert.deepEqual([0, 1, 2, 3].map(dayAt), ["2026-10-25", "2026-10-26", "2026-10-27", "2026-10-28"]);
  assert.deepEqual([0, 1, 2, 3].map((k) => localDay(landingDay(k), mindTimeZone(t.env))), [0, 1, 2, 3].map(dayAt));
  const tova = await entity();
  await restated(tova, "one", "one again", 3);
  await restated(tova, "two", "two again", 2);
  await restated(tova, "three", "three again", 1);
  await flag(true);
  for (const k of [0, 1, 2]) assert.ok(await nextLandingQuestion(t.env, { now: landingDay(k) }), `a question on day ${k}`);
});

test("X8 dry run: a simulated week is one local day a day across the clocks going back and forward, in any zone, at the wall time it began", () => {
  const cases: Array<[string, string, string]> = [
    ["Europe/London", "2026-10-24T23:15:00Z", "00:15 BST on the 25th: the 25th has 25 hours"],
    ["Europe/London", "2026-10-25T23:15:00Z", "the evening after, GMT"],
    ["Europe/London", "2027-03-27T23:15:00Z", "23:15 GMT on the eve of the 28th, which has 23 hours"],
    ["Europe/London", "2027-03-28T00:30:00Z", "the half hour before the clocks go forward"],
    ["America/New_York", "2026-11-01T03:30:00Z", "the day the clocks go back there"],
    ["Australia/Lord_Howe", "2027-04-03T12:45:00Z", "a half-hour change"],
    ["Etc/GMT-5", "2026-10-24T23:15:00Z", "no summer time"],
  ];
  for (const [tz, iso, label] of cases) {
    const start = new Date(iso);
    const wall = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
    for (let d = 0; d < 10; d++) {
      const at = simulatedMoment(start, d, tz);
      assert.equal(localDay(at, tz), addDays(localDay(start, tz), d), `${tz} ${label}: day ${d}`);
      assert.equal(wall(at), wall(start), `${tz} ${label}: day ${d} at the wall time it began`);
    }
  }
});

// ---------------------------------------------------------------------------
// kept_despite (0053) on the read side
// ---------------------------------------------------------------------------

test("kept_despite (0053) on the read side: graph_look walk and episode_recall say it as Linked by you, kept despite its overturn; growth_read counts it only for a mind that has made one; with none, every line and count is what it was", async () => {
  await flag(true);
  const tova = await entity();
  const [x, y, z] = [await obs(tova, "the rowan will never fruit", 300), await obs(tova, "the rowan fruited", 100), await obs(tova, "I keep it", 2)];
  const overturn = await ownLink("observations", y, "observations", x, "overturned", "it fruited");
  await t.db.query(`UPDATE memory_links SET created_at = NOW() - interval '1 hour' WHERE id = $1`, [overturn]);
  const now = new Date();
  const walk = { view: "connections", name: "Tova" };
  const recallOne = async () => JSON.parse(steady(await recallEpisodes(t.env, { scope: "observation", observation_id: x })));
  const linksMade = async (params: Record<string, unknown> = {}) => JSON.stringify(JSON.parse(await handleGrowthRead(t.env, params))[GROWTH_KEYS.links]);

  // No kept_despite: the overturn said as its name, and growth_read the shape it had before 0053.
  const overturned = LINKED_BY_YOU(`observation #${y}`, `observation #${x}`, "overturned", dayOf(new Date(Date.now() - HOUR), now));
  assert.match(overturned, /^Linked by you: observation #\d+ → observation #\d+ \(overturned\), linked \d+ \w{3}(?: \d{4})?$/);
  assert.equal(await handleGraphWalk(t.env, walk), withLinked(await handleMindGraph(t.env, walk), [overturned]));
  assert.deepEqual((await recallOne())[LINKED_KEYS.own], [overturned]);
  const none = '{"continues":0,"resolves":0,"overturned":1,"restates":0,"resonates":0,"changed_mind":0,"rests_on":0}';
  assert.equal(await linksMade(), none);
  // A kept_despite the daemon proposed, or kept to measure itself, is not one the mind made.
  await proposed(z, x, "kept_despite");
  await proposed(z, x, "kept_despite", true);
  assert.equal(await linksMade(), none);
  assert.equal(await handleGraphWalk(t.env, walk), withLinked(await handleMindGraph(t.env, walk), [overturned]));
  await t.db.exec(`DELETE FROM memory_links WHERE written_by LIKE 'daemon:%'`);

  // Kept despite its overturn, with its reason: said in words, newest first, and counted.
  await ownLink("observations", z, "observations", x, "kept_despite", "it held for years");
  const kept = LINKED_BY_YOU(`observation #${z}`, `observation #${x}`, KEPT_DESPITE_SAID, dayOf(now, now));
  assert.match(kept, /^Linked by you: observation #\d+ → observation #\d+ \(kept despite its overturn\), linked \d+ \w{3}(?: \d{4})?$/);
  assert.equal(await handleGraphWalk(t.env, walk), withLinked(await handleMindGraph(t.env, walk), [kept, overturned]));
  assert.deepEqual((await recallOne())[LINKED_KEYS.own], [kept, overturned]);
  assert.equal(await linksMade(), '{"continues":0,"resolves":0,"overturned":1,"restates":0,"resonates":0,"changed_mind":0,"kept_despite":1,"rests_on":0}');
  // Once made, it is listed: 0 when since leaves it out, and when it is retracted.
  assert.equal(await linksMade({ since: dayAt(1) }), '{"continues":0,"resolves":0,"overturned":0,"restates":0,"resonates":0,"changed_mind":0,"kept_despite":0,"rests_on":0}');
  await t.db.exec(`UPDATE memory_links SET status = 'retracted', resolved_at = NOW() WHERE kind = 'kept_despite'`);
  assert.equal(await linksMade(), '{"continues":0,"resolves":0,"overturned":1,"restates":0,"resonates":0,"changed_mind":0,"kept_despite":0,"rests_on":0}');
  // Retracted, the read side no longer shows it.
  assert.equal(await handleGraphWalk(t.env, walk), withLinked(await handleMindGraph(t.env, walk), [overturned]));
});

test("kept_despite (0053) in the landing question, were the daemon ever to propose one (no pass does): asked in Corin's words for that kind; answered, confirmed only with an own overturn standing", async () => {
  const tova = await entity();
  const [x, y, z] = [await obs(tova, "the rowan will never fruit", 300), await obs(tova, "the rowan fruited", 100), await obs(tova, "I keep it", 2)];
  const id = await proposed(z, x, "kept_despite");
  const self = mcpContext({ knownAs: "lived" });

  const q = (await nextLandingQuestion(t.env))!;
  assert.equal(q.kind, "ambiguous_link");
  const ends = await rows<{ id: number; added_at: Date }>(`SELECT id, added_at FROM observations ORDER BY id`);
  const now = new Date();
  const zEnd = LINK_END_SAID(`observation #${z}`, dayOf(ends[2].added_at, now), "I keep it");
  const xEnd = LINK_END_SAID(`observation #${x}`, dayOf(ends[0].added_at, now), "the rowan will never fruit");
  assert.equal(q.text, QUESTION_LINE(ASK_LINK_KEPT_DESPITE(String(id), zEnd, xEnd), HOW_TO_ANSWER_LINK(q.id)));
  assert.equal(ASK_LINK_KEPT_DESPITE("7", "A", "B"), "The daemon proposed link #7: A overturned B, and you keep B all the same. Is it so?");
  assert.ok(q.text.includes(`The daemon proposed link #${id}: ${zEnd} overturned ${xEnd}, and you keep ${xEnd} all the same. Is it so?`), q.text);
  assert.doesNotMatch(q.text, /kept_despite|kept despite/);
  // Every other kind is asked as it always was, the kind as its name (and LINK_RESTS_ON for none).
  assert.equal(ASK_LINK("7", "A", "B", "continues"), "The daemon proposed link #7: A continues B. Is it so?");
  assert.equal(ASK_LINK("7", "A", "B", LINK_RESTS_ON), "The daemon proposed link #7: A rests on B. Is it so?");

  // Nothing of the mind's own overturns what it would keep: answered refuses, as mind_link would, and nothing is written.
  const refused = await handleLandingAnswer(t.env, { id: q.id, choice: "answered", answer: "it held for years" });
  assert.ok(isRefusal(refused), refused);
  assert.ok(refused.includes(LINK_KEPT_DESPITE_NOT_OVERTURNED({ table: "observations", id: String(x) })), refused);
  assert.deepEqual(await rows(`SELECT choice FROM landing_questions WHERE id = $1`, [q.id]), [{ choice: null }]);
  assert.deepEqual(await rows(`SELECT status FROM memory_links WHERE id = $1`, [id]), [{ status: "proposed" }]);

  // Overturned by the mind: answered confirms it, and the answer says the kind in words.
  await ownLink("observations", y, "observations", x, "overturned", "it fruited");
  const answered = await answerLandingQuestion(t.env, self, { id: q.id, choice: "answered", answer: "it held for years" });
  assert.equal(answered.link?.status, "confirmed");
  const said = describeAnswer(answered);
  assert.ok(said.includes(KEPT_LINK(id, `observation #${z}`, `observation #${x}`, KEPT_DESPITE_SAID)), said);
  assert.ok(said.endsWith(` Link #${id}, observation #${z} → observation #${x} (kept despite its overturn): the daemon proposed it; you've confirmed it.`), said);
  assert.doesNotMatch(said, /kept_despite/);
});
