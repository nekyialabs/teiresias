/**
 * Night links read and count properly (round 2 plan, phase 3; links findings 2, 6, 10 and 12, 29 Nov 2026). The night's bound is in
 * candidates, and "on" draws on it as shadow does; about_close leaves out a judged pair before its LIMIT; an event's journals are the ones
 * ABOUT its things; part_of on a two-memory offer is a derivation link. These invert the audit's probes P4, P8 and P9. Every name and
 * memory here is invented.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { nightCallId, resetNightLinksModeCacheForTests, runNightLinks } from "../src/daemon/night-links";
import { LINK_DECIDER_VERSION } from "../src/daemon/link-decider";
import { pairKeyOf } from "../src/memory/link-ends";
import { insertProposal } from "../src/memory/proposals";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { mcpContext } from "../src/memory/context";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { LINK_NIGHT_CANDIDATES, LINK_PAIR_SCAN } from "../src/shared/constants";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { tagForTests } from "./helpers/tag";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log };
holdBaselineBarsForTests();

const unit = (axis: number): number[] => Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));
function at(k: number, cos: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[2 * k] = cos;
  v[2 * k + 1] = Math.sqrt(Math.max(0, 1 - cos * cos));
  return v;
}

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => tagForTests(unit(700)));
  t = await startTestDb();
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});

const TABLES = [
  "judgments", "daemon_proposals", "memory_links", "night_link_cursor", "memory_entities", "embeddings", "event_participants", "co_surfacing",
  "journals", "observations", "events", "lessons", "relations", "mind_self", "entities", "night_log", "link_fade_log", "mind_settings",
];
beforeEach(async () => {
  console.log = () => {};
  for (const table of TABLES) await t.db.exec(`DELETE FROM ${table}`);
  await allowExternalFlowsForTests(t);
  seq = 0;
});
afterEach(() => { console.log = real.log; });

let seq = 0;
async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}
async function setSetting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
  if (key === "night_links") resetNightLinksModeCacheForTests();
}
async function nightLinks(mode: "shadow" | "on"): Promise<void> {
  await setSetting("links", true);
  await setSetting("night_links", mode);
}
async function entity(name = `Thing ${++seq}`): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO entities (name, entity_type, created_at) VALUES ($1, 'concept', NOW() - INTERVAL '100 days') RETURNING id`, [name]))[0].id;
}
async function obs(e: number, content: string, hours: number): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, written_by, known_as, source, added_at) VALUES ($1, $2, 'self', 'lived', 'conversation', NOW() - $3::interval) RETURNING id`,
    [e, content, `${hours} hours`]))[0].id;
}
async function journal(content: string, minutes: number): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at) VALUES (CURRENT_DATE, $1, NOW() - $2::interval) RETURNING id`,
    [content, `${minutes} minutes`]))[0].id;
}
async function about(journalId: number, e: number, o: { role?: string; weight?: number } = {}): Promise<void> {
  await rows(`
    INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
    VALUES ('journals', $1, $2, $3, $4, 'confirmed', 'lived', 'self', NOW())`, [String(journalId), e, o.role ?? "about", o.weight ?? 1]);
}
async function vec(source: "obs" | "journal", id: number, v: number[], entityId = 0): Promise<void> {
  await vectorUpsert(dbOf(t.env), [{
    id: source === "obs" ? `obs-${entityId}-${id}` : `journal-${id}`, values: tagForTests(v, WORKERS_EMBEDDING_MODEL), model: WORKERS_EMBEDDING_MODEL,
    metadata: { source: source === "obs" ? "observation" : "journal", content: "x" },
  }]);
}
/** Two moments 30 minutes apart in one night (the night key is the same), from now on. */
function oneNight(): [Date, Date] {
  let a = new Date(Date.now() + 60_000);
  while (nightCallId(t.env, a) !== nightCallId(t.env, new Date(a.getTime() + 30 * 60_000))) a = new Date(a.getTime() + 3_600_000);
  return [a, new Date(a.getTime() + 30 * 60_000)];
}
const aboutCloseWeighed = async () => (await rows<{ n: number }>(
  `SELECT COUNT(*)::int AS n FROM judgments WHERE subject_type = 'memory_pair' AND cited ->> 'source' = 'about_close'`))[0].n;
/** `n` journals about one thing, `apart` minutes apart (1): n(n-1)/2 about_close pairs. Returns their ids, oldest first. */
async function journalsAbout(e: number, n: number, o: { weight?: number; startMinutes?: number; apart?: number } = {}): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = await journal(`the thimble shelf, note ${i}`, (o.startMinutes ?? 60) + (n - i) * (o.apart ?? 1));
    await about(j, e, { weight: o.weight });
    ids.push(j);
  }
  return ids;
}
/** Candidates weighed tonight by the journals, before the pass: what the night has already used of its bound. */
async function usedTonight(callId: string, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await rows(`
      INSERT INTO judgments (pass, question_set, question_set_version, call_id, chosen, subject_type, cited)
      VALUES ('links', 'links-baseline', $1, $2, 'unrelated', 'memory_pair', $3::jsonb)`,
    [LINK_DECIDER_VERSION, callId, JSON.stringify({ candidate: `journals:${900000 + i}`, pair: `journals:${900000 + i}|observations:1`, source: "journals", mode: "shadow" })]);
  }
}

// ---------------------------------------------------------------------------
// Finding 2: the night's bound is in candidates, and "on" draws on it too
// ---------------------------------------------------------------------------

test("P4: eight journals with five neighbours each use 8 of the night's 40 candidates, not 40, so a ninth later that night is weighed", async () => {
  await nightLinks("shadow");
  for (let k = 0; k < 8; k++) {
    const e = await entity();
    const j = await journal(`the thimble ${k} was lit again`, 24 * 60);
    await vec("journal", j, at(k, 1));
    for (const c of [0.95, 0.93, 0.91, 0.89, 0.87]) {
      const o = await obs(e, `thimble ${k} note ${c}`, 24 * 20);
      await vec("obs", o, at(k, c), e);
    }
  }
  const [first, second] = oneNight();
  await runNightLinks(t.env, first, "shadow");
  const candidates = await rows<{ n: number; pairs: number }>(`
    SELECT COUNT(DISTINCT cited ->> 'candidate')::int AS n, COUNT(DISTINCT cited ->> 'pair')::int AS pairs
    FROM judgments WHERE subject_type = 'memory_pair' AND cited ->> 'source' = 'journals'`);
  assert.deepEqual(candidates[0], { n: 8, pairs: 40 });

  const e = await entity();
  const late = await journal("the ladle was mended", 1);
  await vec("journal", late, at(9, 1));
  const o = await obs(e, "the ladle split", 24 * 20);
  await vec("obs", o, at(9, 0.9), e);
  await runNightLinks(t.env, second, "shadow");
  const weighed = await rows(`SELECT 1 FROM judgments WHERE cited ->> 'candidate' = $1`, [`journals:${late}`]);
  assert.equal(weighed.length, 1, "the ninth journal has room");
});

for (const mode of ["shadow", "on"] as const) {
  test(`${mode}: about_close takes only what the night has left of its bound (in "on" it took ${LINK_PAIR_SCAN} whatever was left)`, async () => {
    await nightLinks(mode);
    const shelf = await entity("Thimble shelf");
    // 15 journals about one thing two hours apart: 105 pairs, each under the offer bar (weight 0.6, a little less for the gap), so
    // none is offered, and each one looked at is kept.
    await journalsAbout(shelf, 15, { weight: 0.6, apart: 120 });
    const [now] = oneNight();
    await usedTonight(nightCallId(t.env, now), LINK_NIGHT_CANDIDATES - 5);
    await runNightLinks(t.env, now, mode);
    const weighed = await aboutCloseWeighed();
    assert.ok(weighed > 0 && weighed <= 5, `weighed ${weighed} pairs with 5 candidates left`);
  });
}

// ---------------------------------------------------------------------------
// Finding 12: about_close leaves out what was judged before its LIMIT
// ---------------------------------------------------------------------------

test("about_close: a new pair is found when the top of the list is all pairs judged before", async () => {
  await nightLinks("shadow");
  const shelf = await entity("Thimble shelf");
  // 20 journals a minute apart: 190 close pairs, all judged on an earlier night. They rank above anything far apart in time.
  const old = await journalsAbout(shelf, 20, { startMinutes: 60 });
  for (let i = 0; i < old.length; i++) {
    for (let k = 0; k < i; k++) {
      const pair = pairKeyOf({ table: "journals", id: String(old[i]) }, { table: "journals", id: String(old[k]) });
      await rows(`
        INSERT INTO judgments (pass, question_set, question_set_version, call_id, chosen, subject_type, cited)
        VALUES ('links', 'links-baseline', $1, 'night-19990101', 'together', 'memory_pair', $2::jsonb)`,
      [LINK_DECIDER_VERSION, JSON.stringify({ candidate: `journals:${old[i]}`, pair, source: "about_close", mode: "shadow" })]);
    }
  }
  // One more journal about the shelf, 40 hours before the newest: a new pair, but far down the list.
  const far = await journal("the thimble shelf, long before", 60 + 40 * 60);
  await about(far, shelf);
  const [now] = oneNight();
  await runNightLinks(t.env, now, "shadow");
  const seen = await rows<{ pair: string }>(`
    SELECT cited ->> 'pair' AS pair FROM judgments WHERE subject_type = 'memory_pair' AND cited ->> 'source' = 'about_close' AND call_id = $1`,
  [nightCallId(t.env, now)]);
  assert.ok(seen.length > 0, "the night found the new pairs below the judged ones");
  assert.ok(seen.every((r) => r.pair.includes(`journals:${far}`)), "and only those");
});

// ---------------------------------------------------------------------------
// Finding 6: an event's journals are the ones ABOUT its things
// ---------------------------------------------------------------------------

async function walk(): Promise<{ ev: number; keeper: number; maker: number }> {
  const keeper = await entity("Thimble keeper");
  const maker = await entity("Ladlemaker");
  const [ev] = await rows<{ id: number }>(
    `INSERT INTO events (title, known_as, written_by, happened_at) VALUES ('the thimble walk', 'lived', 'self', NOW()) RETURNING id`);
  for (const p of [keeper, maker]) await rows(`INSERT INTO event_participants (event_id, entity_id, role) VALUES ($1, $2, 'with')`, [ev.id, p]);
  return { ev: ev.id, keeper, maker };
}
const partOfOffers = () => rows(`SELECT detail FROM daemon_proposals WHERE proposal_type = 'link' AND detail ->> 'kind' = 'part_of'`);

test("P9: a journal that only mentions one of an event's things (a name-pass row) is not offered as part of it", async () => {
  await nightLinks("on");
  const { keeper } = await walk();
  const j = await journal("passed the thimble keeper on the way home", 1);
  await rows(`
    INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
    VALUES ('journals', $1, $2, 'mentions', 0.2, 'confirmed', 'derived', 'daemon:names', NOW())`, [String(j), keeper]);
  const [now] = oneNight();
  await runNightLinks(t.env, now, "on");
  assert.equal((await partOfOffers()).length, 0);
});

test("P9: a journal ABOUT one of the event's things still is, as about_close reads it", async () => {
  await nightLinks("on");
  const { keeper, maker } = await walk();
  const j = await journal("the thimble walk with the keeper and the ladlemaker", 1);
  await about(j, keeper);
  await about(j, maker);
  const light = await journal("thought of the keeper today", 2);
  await about(light, keeper, { weight: 0.4 });
  const [now] = oneNight();
  await runNightLinks(t.env, now, "on");
  const offered = await partOfOffers();
  assert.equal(offered.length, 1, "the journal about both, not the one with a light row");
});

// ---------------------------------------------------------------------------
// Finding 10: part_of on a two-memory offer is a structure link
// ---------------------------------------------------------------------------

test("P8: accepting a two-observation offer as part_of writes a derivation link, part to whole, as offered", async () => {
  await nightLinks("on");
  const e = await entity();
  const older = await obs(e, "the thimble festival", 48);
  const newer = await obs(e, "lit the third thimble", 24);
  const id = await insertProposal(dbOf(t.env), {
    type: "link", fromObsId: newer, toObsId: older, fromEntityId: e, toEntityId: e, reason: "close", confidence: 0.7,
    detail: { kind: "continues" },
  });
  await handleMindProposals(t.env, { action: "accept", proposal_id: id, kind: "part_of" }, mcpContext({ actor: "self:tend" }));
  const links = await rows<{ family: string; kind: string; from_id: string; to_id: string }>(`SELECT family, kind, from_id, to_id FROM memory_links`);
  assert.deepEqual(links, [{ family: "derivation", kind: "part_of", from_id: String(newer), to_id: String(older) }]);
});

test("P8: a history kind on the same offer is still put in time order", async () => {
  await nightLinks("on");
  const e = await entity();
  const older = await obs(e, "the thimble cracked", 48);
  const newer = await obs(e, "mended the thimble", 24);
  const id = await insertProposal(dbOf(t.env), {
    type: "link", fromObsId: older, toObsId: newer, fromEntityId: e, toEntityId: e, reason: "close", confidence: 0.7,
    detail: { kind: "continues" },
  });
  await handleMindProposals(t.env, { action: "accept", proposal_id: id, kind: "resolves" }, mcpContext({ actor: "self:tend" }));
  const links = await rows<{ family: string; kind: string; from_id: string; to_id: string }>(`SELECT family, kind, from_id, to_id FROM memory_links`);
  assert.deepEqual(links, [{ family: "history", kind: "resolves", from_id: String(newer), to_id: String(older) }]);
});
