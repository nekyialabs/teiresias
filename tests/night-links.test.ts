/**
 * Sleep wave P2: night links (src/daemon/night-links.ts). Candidates, older
 * neighbours, the exclusions, the two modes, the caps, the judgments, the
 * tick wiring and mind_health. The decider's own rules are
 * tests/link-decider.test.ts; the mind's answer in ritual_tend is
 * tests/link-tend.test.ts.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import {
  LINK_SCAN_MAX, neighboursOf, nightCallId, nightLinksShadowLine, readLinkCandidates,
  readNightLinksMode, resetNightLinksModeCacheForTests, runNightLinks, storedVector, weighCandidates,
} from "../src/daemon/night-links";
import { processSubconscious } from "../src/daemon/index";
import { LINK_DECIDER_VERSION } from "../src/daemon/link-decider";
import { handleMindHealth } from "../src/tools/mind/health";
import { DAEMON_PASSES, runOnePass } from "../scripts/maintenance/lib/run-pass";
import { setLessonGlueForTests } from "../src/memory/link-proposals";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { BASELINE_THRESHOLDS } from "../src/shared/thresholds";
import {
  LINK_NIGHT_CANDIDATES, LINK_OFFER_NIGHTLY, LINK_PENDING_CAP, LINK_PROPOSAL_TTL_DAYS, LINK_TICK_CANDIDATES,
} from "../src/shared/constants";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { OTHER_EMBEDDING_MODEL, tagForTests } from "./helpers/tag";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => tagForTests(unit(500)));
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});

const TABLES = [
  "mind_self", "judgments", "daemon_proposals", "memory_links", "link_fade_log", "night_log", "embeddings", "thread_entities", "threads",
  "predictions", "co_surfacing", "orphan_observations", "observations", "relations", "entities", "subconscious", "mind_settings",
];
beforeEach(async () => {
  console.log = () => {};
  for (const table of TABLES) await t.db.exec(`DELETE FROM ${table}`);
  await allowExternalFlowsForTests(t);
  resetNightLinksModeCacheForTests();
  seq = 0;
});
import { afterEach } from "node:test";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { NIGHT_LINKS_SHADOW_LINE } from "../src/voice/health";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { tapConnections } from "./helpers/spy-db";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();
afterEach(() => { console.log = real.log; console.error = real.error; });

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const unit = (axis: number): number[] => Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));

/** A unit vector at cosine `cos` to axis(2k), in the plane of axes 2k and 2k+1: groups k never touch each other. */
function at(k: number, cos: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[2 * k] = cos;
  v[2 * k + 1] = Math.sqrt(Math.max(0, 1 - cos * cos));
  return v;
}

let seq = 0;

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string, o: { type?: string; closed?: boolean; createdDays?: number } = {}): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO entities (name, entity_type, created_at, closed_at, closed_reason) VALUES ($1, $2, NOW() - $3::interval, CASE WHEN $4 THEN NOW() END, CASE WHEN $4 THEN 'gone' END) RETURNING id`,
    [name, o.type ?? "concept", `${o.createdDays ?? 100} days`, o.closed ?? false]))[0].id;
}

interface ObsOpts {
  days?: number; hours?: number; weight?: string; knownAs?: string; source?: string; archived?: boolean;
  supersedes?: number | null; touchedDays?: number;
}
async function obs(e: number, content: string, o: ObsOpts = {}): Promise<number> {
  const interval = o.hours !== undefined ? `${o.hours} hours` : `${o.days ?? 1} days`;
  return (await rows<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, known_as, source, written_by, added_at, archived_at, supersedes, touched_at)
    VALUES ($1, $2, $3, $4, $5, 'self', NOW() - $6::interval, CASE WHEN $7 THEN NOW() END, $8, CASE WHEN $9::text IS NULL THEN NULL ELSE NOW() - $9::interval END)
    RETURNING id`,
  [e, content, o.weight ?? "medium", o.knownAs ?? "lived", o.source ?? "conversation", interval, o.archived ?? false, o.supersedes ?? null,
    o.touchedDays === undefined ? null : `${o.touchedDays} days`]))[0].id;
}

async function put(e: number, id: number, vec: number[], model = WORKERS_EMBEDDING_MODEL): Promise<void> {
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${e}-${id}`, values: tagForTests(vec, model), model, metadata: { source: "observation", content: "x" } }]);
}

/**
 * One group k: a candidate (1 day old) in its own entity and an older memory (20 days) at cosine `cos` to it, both in that entity.
 * Returns their ids. Words are chosen so they share some, and the gap is 19 days.
 */
async function group(k: number, cos = 0.9, o: { sameEntity?: boolean; olderOpts?: ObsOpts } = {}): Promise<{ e: number; newer: number; older: number }> {
  const e = await entity(`Entity ${++seq}`);
  const e2 = o.sameEntity === false ? await entity(`Entity ${++seq}`) : e;
  const older = await obs(e2, `the latch jammed ${k}`, { days: 20, ...o.olderOpts });
  const newer = await obs(e, `the hinge mended ${k}`, { days: 1 });
  await put(e2, older, at(k, cos));
  await put(e, newer, at(k, 1));
  return { e, newer, older };
}

const NOW = () => new Date();

const judgments = () => rows<{
  pass: string; question_set: string; question_set_version: string; model: string; provider: string; call_id: string; question_key: string;
  chosen: string; rule_did: string; subject_type: string; subject_id: string; subject_b_id: string; confidence: number; cited: Record<string, unknown>;
}>(`SELECT * FROM judgments ORDER BY id`);
const proposals = () => rows<{ id: number; status: string; from_obs_id: number; to_obs_id: number; reason: string; confidence: number; detail: Record<string, unknown> }>(
  `SELECT * FROM daemon_proposals WHERE proposal_type = 'link' ORDER BY id`);

async function setMode(mode: string | null): Promise<void> {
  resetNightLinksModeCacheForTests();
  if (mode === null) await t.db.exec(`DELETE FROM mind_settings WHERE key = 'night_links'`);
  else await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('night_links', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(mode)]);
}

/** A zone where it is `hour` o'clock now (whole-hour offsets). */
function zoneAt(hour: number): string {
  const off = ((((hour - new Date().getUTCHours()) % 24) + 24 + 12) % 24) - 12;
  return off === 0 ? "Etc/GMT" : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
}

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

test("the switch: off with no row and for anything but the strings shadow and on; shadow; on", async () => {
  assert.equal(await readNightLinksMode(t.env, { fresh: true }), "off");
  for (const stored of ["true", "false", "\"yes\"", "\"ON\"", "1", "null", "{\"mode\":\"on\"}"]) {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('night_links', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [stored]);
    assert.equal(await readNightLinksMode(t.env, { fresh: true }), "off", `stored ${stored}`);
  }
  await setMode("shadow");
  assert.equal(await readNightLinksMode(t.env, { fresh: true }), "shadow");
  await setMode("on");
  assert.equal(await readNightLinksMode(t.env, { fresh: true }), "on");
  // Kept 60 s unless asked fresh.
  await t.db.exec(`UPDATE mind_settings SET value = '"off"'::jsonb WHERE key = 'night_links'`);
  assert.equal(await readNightLinksMode(t.env), "on");
  assert.equal(await readNightLinksMode(t.env, { fresh: true }), "off");
});

// ---------------------------------------------------------------------------
// Candidates
// ---------------------------------------------------------------------------

test("candidates: live, non-derived memories from the last 3 days that carry a mark; the rest are left out", async () => {
  const e = await entity("Garden");
  const heavy = await obs(e, "heavy one", { weight: "heavy" });
  const plain = await obs(e, "plain one");
  const older = await obs(e, "an old memory", { days: 20 });
  const sup = await obs(e, "supersedes the old one", { supersedes: older });
  const touched = await obs(e, "old but edited yesterday", { days: 30, touchedDays: 1 });
  const newEntity = await entity("Fresh", { createdDays: 1 });
  const inFresh = await obs(newEntity, "under a new entity");
  const forThread = await entity("Thread person");
  await rows(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-1', 'intention', 'x', 'active')`);
  await rows(`INSERT INTO thread_entities (thread_id, entity_id) VALUES ('thread-1', $1)`, [forThread]);
  const inThread = await obs(forThread, "under an entity an active thread names");
  const predicted = await obs(e, "named by a failed prediction");
  await rows(`INSERT INTO predictions (claim, expect_by, status, resolved_at, evidence_table, evidence_id) VALUES ('c', CURRENT_DATE, 'failed', NOW(), 'observations', $1)`, [predicted]);

  // Left out.
  await obs(e, "derived reading", { knownAs: "derived" });
  await obs(e, "a gist", { source: "consolidated", knownAs: "derived" });
  await obs(e, "archived", { archived: true });
  await obs(e, "outside the window", { days: 5 });
  const closed = await entity("Closed", { closed: true });
  await obs(closed, "on a closed entity");
  const selfEntity = await entity("Ewart", { type: "person" });
  await rows(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'operator')`, [selfEntity]);
  await obs(selfEntity, "about myself");
  // Two live links and nothing else: no mark at all.
  const busy = await obs(e, "already well linked");
  for (const [i, to] of [older, touched].entries()) {
    await rows(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, resolved_at)
                VALUES ('observations', $1, 'observations', $2, 'history', $3, 'confirmed', 'lived', 'self', NOW())`, [String(busy), String(to), i ? "restates" : "continues"]);
  }

  const found = await readLinkCandidates(t.env, NOW(), { mode: "shadow", limit: 100 });
  const ids = found.map((c) => c.id);
  assert.deepEqual([...ids].sort((a, b) => a - b), [heavy, plain, sup, touched, inFresh, inThread, predicted].sort((a, b) => a - b));
  // Best-marked first: heavy, supersede, new entity, thread and prediction carry two marks (and weakly linked); plain and touched one.
  const tags = Object.fromEntries(found.map((c) => [c.id, c.tags]));
  for (const two of [heavy, sup, inFresh, inThread, predicted]) assert.equal(tags[two], 2, `memory ${two}`);
  for (const one of [plain, touched]) assert.equal(tags[one], 1, `memory ${one}`);
  assert.deepEqual(ids.slice(5).sort(), [plain, touched].sort(), "the one-mark pair comes last");
});

test("candidates: a limit is kept, and one already weighed under this decider is passed over (shadow rows only in shadow)", async () => {
  const e = await entity("Garden");
  const a = await obs(e, "first", { hours: 5 });
  const b = await obs(e, "second", { hours: 4 });
  assert.deepEqual((await readLinkCandidates(t.env, NOW(), { mode: "shadow", limit: 1 })).map((c) => c.id), [b], "newest first");
  await rows(`INSERT INTO judgments (pass, question_set, question_set_version, subject_type, subject_id, subject_b_id, cited)
              VALUES ('links', 'links-baseline', $1, 'pair', $2, 999, '{"mode":"shadow"}')`, [LINK_DECIDER_VERSION, b]);
  assert.deepEqual((await readLinkCandidates(t.env, NOW(), { mode: "shadow", limit: 10 })).map((c) => c.id), [a]);
  assert.deepEqual((await readLinkCandidates(t.env, NOW(), { mode: "on", limit: 10 })).map((c) => c.id), [b, a], "on weighs again what only shadow saw");
  assert.deepEqual((await readLinkCandidates(t.env, NOW(), { mode: "shadow", limit: 10, ignoreJudged: true })).map((c) => c.id), [b, a]);
  // A judgment of another decider version does not count.
  await rows(`UPDATE judgments SET question_set_version = 'v0'`);
  assert.deepEqual((await readLinkCandidates(t.env, NOW(), { mode: "shadow", limit: 10 })).map((c) => c.id), [b, a]);
});

// ---------------------------------------------------------------------------
// Neighbours
// ---------------------------------------------------------------------------

async function weighed(mode: "shadow" | "on" = "shadow") {
  const out: Array<{ from: number; to: number; kind: string; cosine: number; offerable: boolean }> = [];
  for await (const { pairs } of weighCandidates(t.env, NOW(), { mode, scan: 100 })) {
    for (const p of pairs) out.push({ from: p.from, to: p.to, kind: p.decision.kind, cosine: Math.round(p.features.cosine * 100) / 100, offerable: p.offerable });
  }
  return out;
}

test("neighbours: older memories only, close enough, by the candidate's own stored vector", async () => {
  const e = await entity("Garden");
  const candidate = await obs(e, "the hinge mended", { days: 1 });
  await put(e, candidate, at(0, 1));
  const near = await obs(e, "the latch jammed", { days: 20 });
  await put(e, near, at(0, 0.9));
  const far = await obs(e, "the weather", { days: 20 });
  await put(e, far, at(0, 0.5)); // under the Gemini neighbour bar, 0.65
  const newer = await obs(e, "later still", { hours: 2 });
  await put(e, newer, at(0, 0.95)); // newer than the candidate: a link points back, so not a neighbour of it
  const out = await weighed();
  // The candidate's neighbour is `near` only. (`newer` is itself a candidate and has the candidate as its older neighbour.)
  assert.deepEqual(out.filter((p) => p.from === candidate).map((p) => [p.to, p.kind]), [[near, "continues"]]);
  assert.ok(!out.some((p) => p.to === newer), "never a link forward");
});

test("neighbours: the exclusions — derived, archived, closed entity, linked, judged, offered or rejected", async () => {
  const e = await entity("Garden");
  const candidate = await obs(e, "the hinge mended", { days: 1 });
  await put(e, candidate, at(0, 1));
  const mk = async (name: string, o: ObsOpts = {}, ent = e) => {
    const id = await obs(ent, `${name} the latch jammed`, { days: 20, ...o });
    await put(ent, id, at(0, 0.9));
    return id;
  };
  const good = await mk("good");
  await mk("derived", { knownAs: "derived" });
  await mk("gist", { source: "consolidated", knownAs: "derived" });
  await mk("archived", { archived: true });
  await mk("closed", {}, await entity("Closed", { closed: true }));
  const linked = await mk("linked");
  const declined = await mk("declined");
  const judged = await mk("judged");
  const offered = await mk("offered");
  const rejected = await mk("rejected");
  const expiredRecently = await mk("expired recently");
  const expiredLongAgo = await mk("expired long ago");
  await rows(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, resolved_at, judgment)
              VALUES ('observations', $1, 'observations', $2, 'history', 'continues', 'confirmed', 'lived', 'self', NOW(), NULL),
                     ('observations', $3, 'observations', $1, 'history', 'continues', 'declined', 'derived', 'daemon:proposals', NOW(), 'x')`,
  [String(candidate), String(linked), String(declined)]);
  await rows(`INSERT INTO judgments (pass, question_set_version, subject_type, subject_id, subject_b_id, cited)
              VALUES ('links', $1, 'pair', $2, $3, '{"mode":"on"}')`, [LINK_DECIDER_VERSION, candidate, judged]);
  for (const [to, status, ago] of [[offered, "pending", 1], [rejected, "rejected", 1], [expiredRecently, "expired", 10], [expiredLongAgo, "expired", 70]] as const) {
    await rows(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, reason, confidence, status, resolved_at)
                VALUES ('link', $1, $2, 'x', 0.7, $3, CASE WHEN $3 = 'pending' THEN NULL ELSE NOW() - $4::interval END)`,
    [candidate, to, status, `${ago} days`]);
  }
  // Pair by pair (the candidate itself is passed over by readLinkCandidates once it has a judgment): what its neighbours are.
  const [cand] = (await readLinkCandidates(t.env, NOW(), { mode: "on", limit: 100, ignoreJudged: true })).filter((c) => c.id === candidate);
  const stored = (await storedVector(t.env, candidate))!;
  const out = (await neighboursOf(t.env, cand, BASELINE_THRESHOLDS, stored.vec, "on")).map((n) => n.id);
  assert.deepEqual(out.sort((a, b) => a - b), [good, expiredLongAgo].sort((a, b) => a - b));
});

test("neighbours: the shadow-judged pair is dropped in shadow, and weighed again in on", async () => {
  const { newer, older } = await group(0);
  await rows(`INSERT INTO judgments (pass, question_set_version, subject_type, subject_id, subject_b_id, cited)
              VALUES ('links', $1, 'pair', $2, $3, '{"mode":"shadow"}')`, [LINK_DECIDER_VERSION, newer, older]);
  assert.deepEqual(await weighed("shadow"), []);
  assert.deepEqual((await weighed("on")).map((p) => [p.from, p.to]), [[newer, older]]);
});

test("neighbours: the same entity's two most recent older memories, and friends of friends, are weighed too, by the cosine in the same model", async () => {
  const e = await entity("Garden");
  const candidate = await obs(e, "the hinge mended", { days: 1 });
  await put(e, candidate, at(0, 1));
  // Close in the vector space but far down the nearest list: 12 nearer strangers fill topK.
  for (let i = 0; i < 14; i++) {
    const s = await entity(`Stranger ${i}`);
    const id = await obs(s, `stranger ${i}`, { days: 30 });
    await put(s, id, at(0, 0.99 - i * 0.001));
  }
  const sameEntityRecent = await obs(e, "the cellar door bolt", { days: 10 });
  await put(e, sameEntityRecent, at(0, 0.7));
  // A friend of a friend: the candidate is linked to `friend`, which is linked to `fof`.
  const friend = await obs(e, "friend", { days: 30 });
  const fofEntity = await entity("Fof");
  const fof = await obs(fofEntity, "a friend of the friend", { days: 40 });
  await put(fofEntity, fof, at(0, 0.8));
  await rows(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, resolved_at)
              VALUES ('observations', $1, 'observations', $2, 'history', 'continues', 'confirmed', 'lived', 'self', NOW()),
                     ('observations', $2, 'observations', $3, 'history', 'restates', 'confirmed', 'lived', 'self', NOW())`, [String(candidate), String(friend), String(fof)]);
  const out = (await weighed()).filter((p) => p.from === candidate).map((p) => p.to);
  assert.ok(out.includes(sameEntityRecent), "the same entity's recent memory");
  assert.ok(out.includes(fof), "the friend of a friend");
  assert.ok(!out.includes(friend), "the linked friend itself is already linked");
  assert.ok(out.length <= 5 + 2 + 3, "at most 5 by vector, 2 of the same entity, 3 friends of friends");
  assert.equal(out.filter((id) => id !== sameEntityRecent && id !== fof).length, 5, "the strangers fill the five nearest");
});

test("neighbours: a vector of another model is never measured against (each space has its own)", async () => {
  const e = await entity("Garden");
  const candidate = await obs(e, "the hinge mended", { days: 1 });
  await put(e, candidate, at(0, 1));
  const other = await obs(e, "the latch jammed", { days: 20 });
  await put(e, other, at(0, 0.9), OTHER_EMBEDDING_MODEL);
  assert.deepEqual((await weighed()).filter((p) => p.from === candidate), []);
});

test("a candidate with no stored vector is passed over, and no embed call is made", async () => {
  let calls = 0;
  const restore = setEmbedderForTests(async () => { calls++; return tagForTests(unit(1)); });
  try {
    const e = await entity("Garden");
    await obs(e, "the hinge mended", { days: 1 });
    await obs(e, "the latch jammed", { days: 20 });
    assert.deepEqual(await weighed(), []);
    await group(0);
    assert.equal((await weighed()).length, 1);
    assert.equal(calls, 0, "the candidate's stored vector is the query");
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// The pass: shadow and on
// ---------------------------------------------------------------------------

test("shadow: every weighed pair is a judgment of the baseline rules, and nothing else is written", async () => {
  const strong = await group(0, 0.9);
  const weak = await group(1, 0.7); // above the neighbour bar, below the continues bar: unrelated, still kept
  const before = {
    links: await rows(`SELECT id FROM memory_links`), props: await rows(`SELECT id FROM daemon_proposals`),
    obs: await rows(`SELECT id, linked_at, touched_at, archived_at FROM observations ORDER BY id`),
  };
  const result = await runNightLinks(t.env, NOW(), "shadow");
  assert.deepEqual(result, { weighed: 2, candidates: 2, offered: 0, expired: 0 });
  const j = await judgments();
  assert.equal(j.length, 2);
  const byFrom = Object.fromEntries(j.map((r) => [Number(r.subject_id), r]));
  const callId = nightCallId(t.env, NOW());
  assert.match(callId, /^night-\d{8}$/);
  for (const [group, chosen] of [[strong, "continues"], [weak, "unrelated"]] as const) {
    const r = byFrom[group.newer];
    assert.equal(r.pass, "links");
    assert.equal(r.question_set, "links-baseline");
    assert.equal(r.question_set_version, "v4");
    assert.equal(r.model, "baseline-rules");
    assert.equal(r.provider, "rules");
    assert.equal(r.call_id, callId);
    assert.equal(r.question_key, "link_kind");
    assert.equal(r.chosen, chosen);
    assert.equal(r.rule_did, "kept");
    assert.equal(r.subject_type, "pair");
    assert.equal(Number(r.subject_b_id), group.older, "the older memory is the second end");
    assert.equal(r.cited.mode, "shadow");
    assert.equal(r.cited.embedding_model, WORKERS_EMBEDDING_MODEL);
    assert.equal(typeof r.cited.cosine, "number");
    assert.equal(r.cited.proposal, undefined);
  }
  assert.ok(byFrom[strong.newer].confidence > 0.6);
  // Nothing the mind sees: no proposal, no link, no touch.
  assert.deepEqual(await rows(`SELECT id FROM memory_links`), before.links);
  assert.deepEqual(await rows(`SELECT id FROM daemon_proposals`), before.props);
  assert.deepEqual(await rows(`SELECT id, linked_at, touched_at, archived_at FROM observations ORDER BY id`), before.obs);
  // Run again: nothing new to weigh.
  assert.deepEqual(await runNightLinks(t.env, NOW(), "shadow"), { weighed: 0, candidates: 0, offered: 0, expired: 0 });
  assert.equal((await judgments()).length, 2);
});

test("on: a pair worth the mind's attention is a pending link proposal beside its judgment; the others are only kept", async () => {
  const strong = await group(0, 0.9);
  const weak = await group(1, 0.7);
  const result = await runNightLinks(t.env, NOW(), "on");
  assert.deepEqual(result, { weighed: 2, candidates: 2, offered: 1, expired: 0 });
  const p = await proposals();
  assert.equal(p.length, 1);
  assert.deepEqual([p[0].status, p[0].from_obs_id, p[0].to_obs_id], ["pending", strong.newer, strong.older]);
  assert.equal(p[0].detail.kind, "continues");
  assert.ok(p[0].confidence >= 0.6);
  assert.match(p[0].reason, /close and later; cosine 0\.90/);
  assert.doesNotMatch(p[0].reason, /garden|gate/, "no word of a memory");
  const from = await rows<{ entity_id: number }>(`SELECT from_entity_id AS entity_id FROM daemon_proposals WHERE id = $1`, [p[0].id]);
  assert.equal(from[0].entity_id, strong.e);
  const j = await judgments();
  const offered = j.find((r) => Number(r.subject_id) === strong.newer)!;
  const kept = j.find((r) => Number(r.subject_id) === weak.newer)!;
  assert.equal(offered.rule_did, "offered");
  assert.equal(offered.cited.proposal, p[0].id);
  assert.equal(offered.cited.mode, "on");
  assert.equal(kept.rule_did, "kept");
  assert.equal(kept.cited.proposal, undefined);
  // The pair is not offered again.
  assert.deepEqual(await runNightLinks(t.env, NOW(), "on"), { weighed: 0, candidates: 0, offered: 0, expired: 0 });
});

test("shadow, then on: the pairs shadow saw are weighed again and offered", async () => {
  const g = await group(0, 0.9);
  await runNightLinks(t.env, NOW(), "shadow");
  assert.deepEqual(await proposals(), []);
  assert.equal((await runNightLinks(t.env, NOW(), "on")).offered, 1);
  assert.deepEqual((await proposals()).map((p) => [p.from_obs_id, p.to_obs_id]), [[g.newer, g.older]]);
  assert.deepEqual((await judgments()).map((r) => [r.cited.mode, r.rule_did]), [["shadow", "kept"], ["on", "offered"]]);
});

test("the caps: at most 8 candidates a tick, 40 a night; 5 offers a night, 20 waiting", async () => {
  assert.deepEqual([LINK_TICK_CANDIDATES, LINK_NIGHT_CANDIDATES, LINK_OFFER_NIGHTLY, LINK_PENDING_CAP], [8, 40, 5, 20]);
  assert.ok(LINK_SCAN_MAX >= LINK_TICK_CANDIDATES);
  for (let k = 0; k < 10; k++) await group(k, 0.9);
  // A tick weighs 8 candidates; the next, the other 2.
  const first = await runNightLinks(t.env, NOW(), "shadow");
  assert.equal(first.candidates, LINK_TICK_CANDIDATES);
  const second = await runNightLinks(t.env, NOW(), "shadow");
  assert.equal(second.candidates, 2);
  assert.equal((await judgments()).length, 10);

  // The night's candidates: 40 already weighed tonight and the pass stops short of them.
  const callId = nightCallId(t.env, NOW());
  await rows(`INSERT INTO judgments (pass, question_set_version, call_id, subject_type, subject_id, subject_b_id, cited)
              SELECT 'links', 'v1', $1, 'pair', 100000 + g, 1, '{"mode":"shadow"}' FROM generate_series(1, 40) g`, [callId]);
  await group(20, 0.9);
  const stopped = await runNightLinks(t.env, NOW(), "shadow");
  assert.deepEqual(stopped, { weighed: 0, candidates: 0, offered: 0, expired: 0, stopped: "night_candidates" });
});

test("on: at most 5 offers a night; a pair a cap holds back is not kept, so it is weighed again", async () => {
  for (let k = 0; k < 7; k++) await group(k, 0.9);
  const first = await runNightLinks(t.env, NOW(), "on");
  assert.equal(first.offered, LINK_OFFER_NIGHTLY);
  assert.equal(first.stopped, "offers_tonight");
  assert.equal((await proposals()).length, 5);
  assert.equal((await judgments()).length, 5, "the two held back were not kept");
  const again = await runNightLinks(t.env, NOW(), "on");
  assert.deepEqual([again.offered, again.stopped], [0, "offers_tonight"]);
  // Tomorrow night they are offered.
  await rows(`UPDATE judgments SET call_id = 'night-20260101'`);
  const tomorrow = await runNightLinks(t.env, NOW(), "on");
  assert.equal(tomorrow.offered, 2);
  assert.equal((await proposals()).length, 7);
});

test("on: 20 waiting is the cap, not counting one a closed entity holds", async () => {
  const g = await group(0, 0.9);
  const filler = await entity("Filler");
  const closed = await entity("Closed", { closed: true });
  const closedObs = await obs(closed, "held", { days: 40 });
  const other = await obs(filler, "other", { days: 40 });
  // 19 counted, 1 held by the closed entity: room for one.
  for (let i = 0; i < 19; i++) {
    const a = await obs(filler, `a${i}`, { days: 50 });
    await rows(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, reason, confidence) VALUES ('link', $1, $2, 'x', 0.7)`, [a, other]);
  }
  await rows(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, reason, confidence) VALUES ('link', $1, $2, 'x', 0.7)`, [closedObs, other]);
  assert.equal((await runNightLinks(t.env, NOW(), "on")).offered, 1);
  assert.ok((await proposals()).some((p) => p.from_obs_id === g.newer));
  // Now 20 are waiting and the closed one is not counted: a next pair is held back.
  await group(1, 0.9);
  const full = await runNightLinks(t.env, NOW(), "on");
  assert.deepEqual([full.offered, full.stopped], [0, "pending_cap"]);
});

test("on: an unanswered offer older than 21 days expires, and the pair can be offered again only after 60", async () => {
  const g = await group(0, 0.9);
  await runNightLinks(t.env, NOW(), "on");
  assert.equal(LINK_PROPOSAL_TTL_DAYS, 21);
  await rows(`UPDATE daemon_proposals SET proposed_at = NOW() - interval '22 days'`);
  const r = await runNightLinks(t.env, NOW(), "on");
  assert.equal(r.expired, 1);
  assert.deepEqual((await proposals()).map((p) => p.status), ["expired"]);
  assert.equal(r.offered, 0, "an expiry under 60 days old holds the pair back");
  // Not in shadow: no proposals there, nothing to expire.
  await rows(`UPDATE daemon_proposals SET status = 'pending', resolved_at = NULL`);
  assert.equal((await runNightLinks(t.env, NOW(), "shadow")).expired, 0);
  assert.deepEqual((await proposals()).map((p) => p.status), ["pending"]);
  void g;
});

test("a pass that writes through a fresh pool sees tonight's id: the night is the dream date", async () => {
  const env = { ...t.env, MIND_TIMEZONE: "Etc/GMT" } as Env;
  assert.equal(nightCallId(env, new Date("2026-10-20T23:30:00Z")), "night-20261021", "from 22:00 the night belongs to tomorrow");
  assert.equal(nightCallId(env, new Date("2026-10-21T03:30:00Z")), "night-20261021", "the small hours are the same night");
  assert.equal(nightCallId(env, new Date("2026-10-21T14:00:00Z")), "night-20261021", "by day, today's");
});

// ---------------------------------------------------------------------------
// mind_health
// ---------------------------------------------------------------------------

test("mind_health: in shadow, one line with the week's pairs and those that would have been offered; none while nothing was weighed; none out of shadow", async () => {
  await setMode("shadow");
  assert.equal(await nightLinksShadowLine(t.env), null);
  await group(0, 0.9);
  await group(1, 0.7);
  await runNightLinks(t.env, NOW(), "shadow");
  assert.equal(await nightLinksShadowLine(t.env), NIGHT_LINKS_SHADOW_LINE(2, 1));
  assert.equal(NIGHT_LINKS_SHADOW_LINE(2, 1), "Night links (shadow): 2 pairs weighed, 1 would have been offered this week");
  const health = await handleMindHealth(t.env);
  assert.match(health, /\n {2}Night links \(shadow\): 2 pairs weighed, 1 would have been offered this week/);
  await setMode("on");
  assert.equal(await nightLinksShadowLine(t.env), null);
  assert.doesNotMatch(await handleMindHealth(t.env), /Night links/);
  await setMode(null);
  assert.doesNotMatch(await handleMindHealth(t.env), /Night links|Link fade/);
});

// ---------------------------------------------------------------------------
// The tick
// ---------------------------------------------------------------------------

const passRows = async (name: string) => rows<{ pass: string; ok: boolean; n: number | null }>(`SELECT pass, ok, n FROM night_log WHERE pass = $1`, [name]);

test("the tick: by night, shadow runs the pass and counts it; by day, never; off leaves no trace", async () => {
  await group(0, 0.9);
  const night = { ...t.env, MIND_TIMEZONE: zoneAt(2) } as Env;
  const day = { ...t.env, MIND_TIMEZONE: zoneAt(14) } as Env;

  for (const stored of [null, "off", "yes"]) {
    await setMode(stored);
    await t.db.exec(`DELETE FROM night_log`);
    assert.deepEqual(await processSubconscious(night), { ran: true });
    assert.ok((await rows(`SELECT pass FROM night_log`)).length > 0, "the night ran its passes");
    assert.deepEqual(await passRows("Night links"), []);
    assert.deepEqual(await judgments(), []);
  }

  await setMode("shadow");
  await t.db.exec(`DELETE FROM night_log`);
  assert.deepEqual(await processSubconscious(day), { ran: true });
  assert.deepEqual(await passRows("Night links"), []);

  assert.deepEqual(await processSubconscious(night), { ran: true });
  assert.deepEqual(await passRows("Night links"), [{ pass: "Night links", ok: true, n: 1 }]);
  assert.equal((await judgments()).length, 1);
  assert.deepEqual(await proposals(), []);
});

test("the tick: a failure of the pass does not stop the tick; the other passes run and the snapshot is kept", async () => {
  await setMode("shadow");
  await group(0, 0.9);
  await t.db.exec(`ALTER TABLE judgments RENAME TO judgments_gone`);
  const errors: string[] = [];
  console.error = console.log = (...a: unknown[]) => { errors.push(a.join(" ")); };
  try {
    const night = { ...t.env, MIND_TIMEZONE: zoneAt(2) } as Env;
    assert.deepEqual(await processSubconscious(night), { ran: true });
  } finally {
    await t.db.exec(`ALTER TABLE judgments_gone RENAME TO judgments`);
  }
  assert.ok(errors.some((e) => e.includes("Night links failed") || e.includes("Night links: schema not migrated")), errors.join("\n"));
  assert.ok((await rows(`SELECT pass FROM night_log WHERE pass = 'Parity check'`)).length > 0 || (await rows(`SELECT pass FROM night_log`)).length > 1);
  assert.equal((await rows(`SELECT id FROM subconscious`)).length, 1);
});

test("the tick: link fade runs only with its switch, and the lesson pass only with lesson_proposals, lessons and external_consolidation", async () => {
  const calls: string[] = [];
  const restore = setLessonGlueForTests({ runLessonProposals: async (_env, now) => { calls.push(now.toISOString()); return { proposed: 2 }; } });
  try {
    const night = { ...t.env, MIND_TIMEZONE: zoneAt(2) } as Env;
    const setFlag = (key: string, on: boolean | null) => on === null
      ? t.db.query(`DELETE FROM mind_settings WHERE key = $1`, [key])
      : t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(on)]);

    // Nothing on: neither pass, no row.
    await processSubconscious(night);
    assert.deepEqual(await passRows("Link fade"), []);
    assert.deepEqual(await passRows("Lesson proposals"), []);
    assert.deepEqual(calls, []);

    await setFlag("link_fade", true);
    await setFlag("lesson_proposals", true);
    await t.db.exec(`DELETE FROM night_log`);
    await processSubconscious(night);
    assert.deepEqual(await passRows("Link fade"), [{ pass: "Link fade", ok: true, n: 0 }]);
    // lesson_proposals alone: lessons off, so a kept lesson could never be found; the pass is not run (system check S2).
    assert.deepEqual(await passRows("Lesson proposals"), []);
    assert.deepEqual(calls, []);

    await setFlag("lessons", true);
    await t.db.exec(`DELETE FROM night_log`);
    await processSubconscious(night);
    assert.deepEqual(await passRows("Lesson proposals"), [{ pass: "Lesson proposals", ok: true, n: 2 }]);
    assert.equal(calls.length, 1);

    // Rusty: external_consolidation off keeps lessons off whatever lesson_proposals says; nothing is called.
    await setFlag("external_consolidation", false);
    await t.db.exec(`DELETE FROM night_log`);
    await processSubconscious(night);
    assert.deepEqual(await passRows("Lesson proposals"), []);
    assert.equal(calls.length, 1);
    await setFlag("external_consolidation", null);

    // By day, neither.
    await t.db.exec(`DELETE FROM night_log`);
    await processSubconscious({ ...t.env, MIND_TIMEZONE: zoneAt(14) } as Env);
    assert.deepEqual(await passRows("Link fade"), []);
    assert.deepEqual(await passRows("Lesson proposals"), []);
    assert.equal(calls.length, 1);
  } finally {
    restore();
  }
});

test("on: a candidate whose offers would pass the night's five is left whole, to be weighed again; one pair is never half-kept", async () => {
  for (let k = 0; k < 4; k++) await group(k, 0.9);
  // Two close older memories for one more candidate, a day older than the rest so it comes last.
  const e = await entity("Two neighbours");
  const o1 = await obs(e, "the latch jammed", { days: 20 });
  const o2 = await obs(e, "the bolt jammed", { days: 21 });
  const c = await obs(e, "the hinge mended", { days: 2 });
  await put(e, o1, at(9, 0.9));
  await put(e, o2, at(9, 0.9));
  await put(e, c, at(9, 1));
  const first = await runNightLinks(t.env, NOW(), "on");
  assert.deepEqual([first.offered, first.stopped], [4, "offers_tonight"]);
  assert.ok(!(await judgments()).some((j) => Number(j.subject_id) === c), "nothing of that candidate was kept");
  // The next night it is weighed whole, and both pairs are offered.
  await rows(`UPDATE judgments SET call_id = 'night-20260101'`);
  const next = await runNightLinks(t.env, NOW(), "on");
  assert.equal(next.offered, 2);
  assert.deepEqual((await proposals()).filter((p) => p.from_obs_id === c).map((p) => p.to_obs_id).sort(), [o1, o2].sort());
});

test("run-pass --pass night-links: refuses by day, says off for a mind that did not choose it, and otherwise runs the daemon's own pass in its mode", async () => {
  await group(0, 0.9);
  const args = { mind: "CORIN", pass: "night-links" as const, force: false, regenerate: false };
  const day = { ...DAEMON_PASSES, isNight: () => false };
  const night = { ...DAEMON_PASSES, isNight: () => true };
  assert.match((await runOnePass(t.env, args, day))[0], /night-only pass and it is day for this mind; add --force/);
  assert.match((await runOnePass(t.env, args, night))[0], /night_links off .*nothing was run/);
  assert.deepEqual(await judgments(), []);
  await setMode("shadow");
  assert.match((await runOnePass(t.env, { ...args, force: true }, day))[0], /night links \(shadow\): 1 pair weighed from 1 candidate, nothing offered \(shadow\)/);
  assert.equal((await judgments()).length, 1);
  assert.deepEqual(await proposals(), []);
  await setMode("on");
  await rows(`UPDATE judgments SET call_id = 'night-20260101'`);
  assert.match((await runOnePass(t.env, args, night))[0], /night links \(on\): 1 pair weighed from 1 candidate, 1 offered in ritual_tend/);
  assert.equal((await proposals()).length, 1);
});

test("a night tick's links pass is bounded: 20 candidates waiting, one tick weighs 8 and stays well inside the tick's budget", async () => {
  for (let k = 0; k < 20; k++) await group(k, 0.9);
  const started = Date.now();
  const r = await runNightLinks(t.env, NOW(), "shadow");
  const ms = Date.now() - started;
  assert.equal(r.candidates, LINK_TICK_CANDIDATES);
  // PGlite is slower than the server's Postgres; the bound is generous, the point is that it does not grow with the backlog.
  assert.ok(ms < 4000, `${ms} ms`);
});

test("pairless candidates are remembered as looked at: 25 high-marked ones with nothing close do not starve the related pair, and are not re-scanned every tick", async () => {
  // 25 heavy memories (two marks each), each alone in its own space: nothing close to weigh them against.
  for (let i = 0; i < 25; i++) {
    const e = await entity(`Lonely ${i}`);
    const id = await obs(e, `a quiet note ${i}`, { weight: "heavy", hours: 2 });
    await put(e, id, at(100 + i, 1));
  }
  // One related pair, a single mark: it ranks after every lonely one.
  const { newer, older } = await group(0, 0.9);
  assert.ok(LINK_SCAN_MAX < 26, "the lonely ones fill a whole scan and then some");

  let vectorQueries = 0;
  const counted = { ...t.env, DB_OVERRIDE: tapConnections(dbOf(t.env), (sql) => { if (/FROM embeddings e\b/.test(sql) && /ORDER BY e\.embedding <=>/.test(sql)) vectorQueries++; }) } as typeof t.env;
  {
    const first = await runNightLinks(counted, NOW(), "shadow");
    assert.equal(first.weighed, 0, "the first scan is the lonely ones");
    assert.equal(vectorQueries, LINK_SCAN_MAX, "each looked at once");
    const marks = () => rows<{ subject_id: string; chosen: string; rule_did: string; subject_b_id: string | null }>(
      `SELECT subject_id, chosen, rule_did, subject_b_id FROM judgments WHERE subject_type = 'observation' ORDER BY id`);
    assert.equal((await marks()).length, LINK_SCAN_MAX);
    assert.ok((await marks()).every((m) => m.chosen === "no_pair" && m.rule_did === "kept" && m.subject_b_id === null));

    const second = await runNightLinks(counted, NOW(), "shadow");
    assert.equal(second.weighed, 1, "the second tick gets past them to the related pair");
    assert.equal(second.candidates, 1);
    const pair = (await judgments()).filter((j) => j.subject_type === "pair");
    assert.deepEqual(pair.map((j) => [Number(j.subject_id), Number(j.subject_b_id)]), [[newer, older]]);
    assert.equal((await marks()).length, 25, "every lonely one looked at exactly once");
    assert.equal(vectorQueries, 26, "25 lonely, then the pair");

    // Nothing is scanned again: an idle tick reads the candidate list and stops.
    vectorQueries = 0;
    const third = await runNightLinks(counted, NOW(), "shadow");
    assert.deepEqual([third.weighed, third.candidates], [0, 0]);
    assert.equal(vectorQueries, 0);
    assert.equal((await marks()).length, 25);
  }
  // The marks are not pairs: the shadow line counts the one pair and no more.
  await setMode("shadow");
  const line = await nightLinksShadowLine(t.env);
  assert.ok(line && line.startsWith("Night links (shadow): 1 pairs weighed"), String(line));
});

test("a pairless candidate is looked at again when the mind edits it, or after the recheck days, and a missing vector after one", async () => {
  const e = await entity("Quiet");
  const a = await obs(e, "alone", { weight: "heavy", hours: 3 });
  await put(e, a, at(100, 1));
  const noVec = await obs(await entity("Unembedded"), "no vector yet", { weight: "heavy", hours: 4 });
  const ids = async () => (await readLinkCandidates(t.env, NOW(), { mode: "shadow", limit: 10 })).map((c) => c.id).sort((x, y) => x - y);

  await runNightLinks(t.env, NOW(), "shadow");
  const marks = await rows<{ subject_id: string; chosen: string }>(`SELECT subject_id, chosen FROM judgments WHERE subject_type = 'observation' ORDER BY subject_id`);
  assert.deepEqual(marks.map((m) => [Number(m.subject_id), m.chosen]), [[a, "no_pair"], [noVec, "no_vector"]]);
  assert.deepEqual(await ids(), [], "both remembered");
  // The dry run ignores the memory of having looked.
  assert.equal((await readLinkCandidates(t.env, NOW(), { mode: "shadow", limit: 10, ignoreJudged: true })).length, 2);

  // The mind edits one: it is looked at again.
  await rows(`UPDATE observations SET touched_at = NOW() + INTERVAL '1 second' WHERE id = $1`, [a]);
  assert.deepEqual(await ids(), [a]);
  await rows(`UPDATE observations SET touched_at = NULL WHERE id = $1`, [a]);
  assert.deepEqual(await ids(), []);

  // A missing vector is tried again after a day, a lonely memory after two.
  await rows(`UPDATE judgments SET at = NOW() - INTERVAL '25 hours' WHERE subject_type = 'observation'`);
  assert.deepEqual(await ids(), [noVec]);
  await rows(`UPDATE judgments SET at = NOW() - INTERVAL '49 hours' WHERE subject_type = 'observation'`);
  assert.deepEqual(await ids(), [a, noVec].sort((x, y) => x - y));
  // A mark of another decider version does not count.
  await rows(`UPDATE judgments SET at = NOW(), question_set_version = 'v0'`);
  assert.deepEqual(await ids(), [a, noVec].sort((x, y) => x - y));
});

test("audit 5, finding 4: offers past the night's allowance inside one candidate are deferred, not lost, and offered on a later night", async () => {
  await setMode("on");
  const e = await entity("Garden");
  const filler = await entity("Filler");
  const other = await obs(filler, "other", { days: 40 });
  // Four link offers already waiting: tonight's allowance is 4.
  for (let i = 0; i < 4; i++) {
    const a = await obs(filler, `a${i}`, { days: 50 });
    await rows(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, reason, confidence) VALUES ('link', $1, $2, 'backlog', 0.7)`, [a, other]);
  }
  const candidate = await obs(e, "the hinge mended", { days: 1 });
  await put(e, candidate, at(0, 1));
  for (let i = 0; i < 6; i++) {
    const older = await obs(e, `the latch jammed, the ${i} time`, { days: 10 + i });
    await put(e, older, at(0, 0.9));
  }
  const first = await runNightLinks(t.env, NOW(), "on");
  assert.equal(first.offered, 4);
  const held = (await judgments()).filter((j) => j.cited.deferred === true);
  assert.ok(held.length >= 1, "the pairs past the allowance are kept deferred");
  assert.ok(held.every((j) => j.rule_did === null && Number(j.subject_id) === candidate));

  // The mind answers; a later night weighs the candidate again for the deferred pairs alone, and offers them.
  for (const p of await proposals()) await rows(`UPDATE daemon_proposals SET status = 'rejected', resolved_at = NOW() WHERE id = $1`, [p.id]);
  const later = new Date(Date.now() + 86_400_000);
  const second = await runNightLinks(t.env, later, "on");
  // The deferred pairs, and any neighbour the first night's five left out, which is now in reach.
  assert.ok(second.offered >= held.length);
  const offeredTo = (await proposals()).filter((p) => p.reason !== "backlog").map((p) => p.to_obs_id).sort();
  assert.equal(new Set(offeredTo).size, offeredTo.length, "no pair is offered twice");
  assert.deepEqual(held.map((j) => Number(j.subject_b_id)).every((id) => offeredTo.includes(id)), true);

  // Nothing deferred is left open: the candidate is not picked again.
  const third = await runNightLinks(t.env, new Date(Date.now() + 2 * 86_400_000), "on");
  assert.equal(third.offered, 0);
});

test("round 2, links finding 14: a deferred pair comes back after the 3-day window has passed its memory", async () => {
  await setMode("on");
  const e = await entity("Garden");
  const filler = await entity("Filler");
  const other = await obs(filler, "other", { days: 40 });
  for (let i = 0; i < 4; i++) {
    const a = await obs(filler, `a${i}`, { days: 50 });
    await rows(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, reason, confidence) VALUES ('link', $1, $2, 'backlog', 0.7)`, [a, other]);
  }
  const candidate = await obs(e, "the hinge mended", { days: 1 });
  await put(e, candidate, at(0, 1));
  for (let i = 0; i < 6; i++) {
    const older = await obs(e, `the latch jammed, the ${i} time`, { days: 10 + i });
    await put(e, older, at(0, 0.9));
  }
  await runNightLinks(t.env, NOW(), "on");
  const held = (await judgments()).filter((j) => j.cited.deferred === true);
  assert.ok(held.length >= 1);
  for (const p of await proposals()) await rows(`UPDATE daemon_proposals SET status = 'rejected', resolved_at = NOW() WHERE id = $1`, [p.id]);
  // Three full nights go by: the memory is now five days old, outside LINK_NIGHT_WINDOW_DAYS.
  const later = new Date(Date.now() + 4 * 86_400_000);
  const found = await readLinkCandidates(t.env, later, { mode: "on", limit: 10 });
  assert.deepEqual(found.map((c) => c.id), [candidate], "brought back by its deferred pair alone");
  const second = await runNightLinks(t.env, later, "on");
  assert.ok(second.offered >= held.length, "the deferred pairs are weighed and offered");
  // Nothing deferred is left open: the old memory is not picked again.
  assert.deepEqual(await readLinkCandidates(t.env, new Date(Date.now() + 5 * 86_400_000), { mode: "on", limit: 10 }), []);
});
